import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import { openDb } from "./db.js";
import { AuthManager } from "./auth.js";
import { buildApp } from "./app.js";
import type { TraefikManager } from "./traefik.js";
import type { OchotonaConfig } from "./config.js";

async function makeAppAsync(
  cfgOverrides: Partial<OchotonaConfig> = {},
): Promise<{
  app: FastifyInstance;
  db: Database.Database;
  dir: string;
}> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-api-"));
  const cfg: OchotonaConfig = {
    allowNonLocalBinds: false,
    stateDir: dir,
    dbPath: path.join(dir, "ochotona.db"),
    proxyConfigDir: path.join(dir, "traefik"),
    componentsDir: path.join(dir, "components"),
    backupDir: path.join(dir, "backups"),
    catalogPath: path.join(dir, "catalog.json"),
    proxyBind: "127.0.0.1",
    proxyPort: 8080,
    uiBind: "127.0.0.1",
    uiPort: 8317,
    proxyApiBind: "127.0.0.1",
    proxyApiPort: 9317,
    ...cfgOverrides,
  };
  fs.mkdirSync(cfg.proxyConfigDir, { recursive: true });
  const db = openDb(cfg.dbPath);
  const auth = new AuthManager(db);
  const traefik = {
    health: async () => ({ reachable: false, detail: "stub", checkedAt: new Date().toISOString() }),
    observeRouters: async () => [],
    getComponent: () => null,
  } as unknown as TraefikManager;
  const app = await buildApp({ cfg, db, auth, traefik, webDist: "/nonexistent" });
  return { app, db, dir };
}

const PASSWORD = "correct-horse-battery";

async function setupAndLogin(app: FastifyInstance): Promise<string> {
  const setup = await app.inject({ method: "POST", url: "/api/auth/setup", payload: { password: PASSWORD } });
  expect(setup.statusCode).toBe(200);
  return setup.headers["set-cookie"]!.split(";")[0];
}

describe("api", () => {
  let ctx: Awaited<ReturnType<typeof makeAppAsync>>;
  beforeEach(async () => {
    ctx = await makeAppAsync();
  });

  it("requires authentication for product routes", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/api/services" });
    expect(res.statusCode).toBe(401);
    const state = await ctx.app.inject({ method: "GET", url: "/api/state" });
    expect(state.statusCode).toBe(401);
  });

  it("runs the setup/login flow", async () => {
    const status = await ctx.app.inject({ method: "GET", url: "/api/auth/status" });
    expect(status.json().setupComplete).toBe(false);

    const cookie = await setupAndLogin(ctx.app);
    const again = await ctx.app.inject({ method: "GET", url: "/api/auth/status", headers: { cookie } });
    expect(again.json().setupComplete).toBe(true);
    expect(again.json().authenticated).toBe(true);

    // Second setup is refused.
    const second = await ctx.app.inject({ method: "POST", url: "/api/auth/setup", payload: { password: "another-password" } });
    expect(second.statusCode).toBe(409);

    // Wrong password is refused.
    const bad = await ctx.app.inject({ method: "POST", url: "/api/auth/login", payload: { password: "wrong-password-wrong" } });
    expect(bad.statusCode).toBe(401);
  });

  it("performs service CRUD through the API", async () => {
    const cookie = await setupAndLogin(ctx.app);
    const created = await ctx.app.inject({
      method: "POST",
      url: "/api/services",
      headers: { cookie },
      payload: { spec: { name: "docs", upstream: { host: "10.0.0.5", port: 3000 }, reachability: "local" } },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().service.id;

    const list = await ctx.app.inject({ method: "GET", url: "/api/services", headers: { cookie } });
    expect(list.json().services).toHaveLength(1);

    const updated = await ctx.app.inject({
      method: "PUT",
      url: `/api/services/${id}`,
      headers: { cookie },
      payload: { spec: { name: "docs", upstream: { host: "10.0.0.6", port: 4000 } } },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().service.spec.upstream.port).toBe(4000);

    const removed = await ctx.app.inject({ method: "DELETE", url: `/api/services/${id}`, headers: { cookie } });
    expect(removed.statusCode).toBe(200);
    const after = await ctx.app.inject({ method: "GET", url: "/api/services", headers: { cookie } });
    expect(after.json().services).toHaveLength(0);
  });

  it("allows recreating a deleted service through the API (no 500 on UNIQUE)", async () => {
    const cookie = await setupAndLogin(ctx.app);
    const spec = { name: "docs", upstream: { host: "10.0.0.5", port: 3000 }, reachability: "local" };
    const created = await ctx.app.inject({
      method: "POST", url: "/api/services", headers: { cookie }, payload: { spec },
    });
    expect(created.statusCode).toBe(201);
    const removed = await ctx.app.inject({
      method: "DELETE", url: `/api/services/${created.json().service.id}`, headers: { cookie },
    });
    expect(removed.statusCode).toBe(200);
    const recreated = await ctx.app.inject({
      method: "POST", url: "/api/services", headers: { cookie }, payload: { spec },
    });
    expect(recreated.statusCode).toBe(201);
    expect(recreated.json().service.id).not.toBe(created.json().service.id);
  });

  it("refuses unsupported reachability with a clear error", async () => {
    const cookie = await setupAndLogin(ctx.app);
    const res = await ctx.app.inject({
      method: "POST",
      url: "/api/services",
      headers: { cookie },
      payload: { spec: { name: "public", upstream: { host: "10.0.0.5", port: 3000 }, reachability: "public" } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/not supported/);
  });

  it("plan -> apply requires a confirm token", async () => {
    const cookie = await setupAndLogin(ctx.app);
    await ctx.app.inject({
      method: "POST",
      url: "/api/services",
      headers: { cookie },
      payload: { spec: { name: "docs", upstream: { host: "10.0.0.5", port: 3000 } } },
    });
    const plan = await ctx.app.inject({ method: "GET", url: "/api/plan", headers: { cookie } });
    expect(plan.json().changes).toHaveLength(1);
    expect(plan.json().accessExpanding).toBe(true);

    const noToken = await ctx.app.inject({ method: "POST", url: "/api/apply", headers: { cookie }, payload: {} });
    expect(noToken.statusCode).toBe(400);

    const badToken = await ctx.app.inject({
      method: "POST",
      url: "/api/apply",
      headers: { cookie },
      payload: { confirmToken: "nope" },
    });
    expect(badToken.statusCode).toBe(400);
    expect(badToken.json().error).toMatch(/Invalid confirmation token/);
  });

  it("state endpoint reports drift and setup status", async () => {
    const cookie = await setupAndLogin(ctx.app);
    await ctx.app.inject({
      method: "POST",
      url: "/api/services",
      headers: { cookie },
      payload: { spec: { name: "docs", upstream: { host: "10.0.0.5", port: 3000 } } },
    });
    const state = await ctx.app.inject({ method: "GET", url: "/api/state", headers: { cookie } });
    const body = state.json();
    expect(body.services).toHaveLength(1);
    expect(body.proxy.health.reachable).toBe(false);
    expect(body.proxy.drift.join(" ")).toMatch(/ochotona-docs/);
  });

  it("state endpoint reports local-only exposure for default loopback binds", async () => {
    const cookie = await setupAndLogin(ctx.app);
    const state = await ctx.app.inject({ method: "GET", url: "/api/state", headers: { cookie } });
    expect(state.json().exposure).toEqual({ localOnly: true, nonLoopbackBinds: [] });
  });

  it("state endpoint honestly labels an opted-in non-loopback bind as non-local", async () => {
    const nonLocalCtx = await makeAppAsync({
      allowNonLocalBinds: true,
      proxyBind: "0.0.0.0",
    });
    const cookie = await setupAndLogin(nonLocalCtx.app);
    const state = await nonLocalCtx.app.inject({ method: "GET", url: "/api/state", headers: { cookie } });
    const exposure = state.json().exposure;
    expect(exposure.localOnly).toBe(false);
    expect(exposure.nonLoopbackBinds).toEqual([
      { source: "OCHOTONA_PROXY_BIND", bind: "0.0.0.0", role: "the managed proxy" },
    ]);
  });

  it("backup endpoint produces a manifest", async () => {
    const cookie = await setupAndLogin(ctx.app);
    const res = await ctx.app.inject({ method: "POST", url: "/api/backup", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json().manifest.manifestVersion).toBe(1);
    expect(fs.existsSync(res.json().path)).toBe(true);
  });

  it("restore endpoint requires explicit confirmation", async () => {
    const cookie = await setupAndLogin(ctx.app);
    const backup = await ctx.app.inject({ method: "POST", url: "/api/backup", headers: { cookie } });
    const noConfirm = await ctx.app.inject({
      method: "POST",
      url: "/api/restore",
      headers: { cookie },
      payload: { path: backup.json().path },
    });
    expect(noConfirm.statusCode).toBe(400);
    const missing = await ctx.app.inject({
      method: "POST",
      url: "/api/restore",
      headers: { cookie },
      payload: { path: "/nonexistent.tar.gz", confirm: true },
    });
    expect(missing.statusCode).toBe(404);

    // A matching restore succeeds and reports (empty) warnings explicitly.
    const restored = await ctx.app.inject({
      method: "POST",
      url: "/api/restore",
      headers: { cookie },
      payload: { path: backup.json().path, confirm: true },
    });
    expect(restored.statusCode).toBe(200);
    expect(restored.json().warnings).toEqual([]);
    expect(restored.json().warning).toMatch(/Restart the application/);
  });
});