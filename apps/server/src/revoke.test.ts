import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { openDb } from "./db.js";
import { AuthManager } from "./auth.js";
import { buildApp } from "./app.js";
import { createService, listServices, markApplied } from "./services.js";
import { computePlan, applyPlan } from "./apply.js";
import { emergencyRevoke, recoverService, revokeHistory } from "./revoke.js";
import { renderDynamicConfig } from "./render.js";
import { createBackup } from "./backup.js";
import type { TraefikManager } from "./traefik.js";
import type { ObservedRouter } from "./types.js";
import type { OchotonaConfig } from "./config.js";

/**
 * Offline tests for local emergency revocation and recovery.
 * All proxy interaction goes through an injected fixture manager; no network,
 * no real proxy, no credentials.
 */

interface FixtureManager {
  /** Routers the fixture proxy currently serves. */
  routers: ObservedRouter[];
  reachable: boolean;
  observeRouters: () => Promise<ObservedRouter[]>;
  health: () => Promise<{ reachable: boolean; detail: string; checkedAt: string }>;
}

function makeFixture(): FixtureManager {
  return {
    routers: [],
    reachable: true,
    async observeRouters() {
      return this.reachable ? this.routers.map((r) => ({ ...r })) : [];
    },
    async health() {
      return {
        reachable: this.reachable,
        detail: this.reachable ? "fixture ok" : "fixture down",
        checkedAt: new Date().toISOString(),
      };
    },
  };
}

const spec = (name: string, port = 3000) => ({
  name,
  upstream: { host: "10.0.0.9", port, protocol: "http" as const },
  reachability: "local" as const,
});

function makeCtx() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-revoke-"));
  const db = openDb(path.join(dir, "test.db"));
  const cfg = { proxyConfigDir: dir };
  const proxy = makeFixture();
  const manager = proxy as unknown as TraefikManager;
  return { db, cfg, manager, proxy, dir };
}

/** Create a service and drive it to observed applied state. */
async function applyService(ctx: ReturnType<typeof makeCtx>, name: string) {
  const svc = createService(ctx.db, spec(name));
  const plan = computePlan(ctx.db);
  ctx.proxy.routers.push({ name: `ochotona-${name}`, enabled: true });
  const result = await applyPlan(ctx.db, ctx.cfg, ctx.manager, plan.confirmToken, 500);
  expect(result.failed).toBe(false);
  return svc;
}

describe("emergency revoke (module)", () => {
  let ctx: ReturnType<typeof makeCtx>;
  beforeEach(() => {
    ctx = makeCtx();
  });

  it("removes routing and confirms the removal by observation", async () => {
    await applyService(ctx, "docs");
    const svc = listServices(ctx.db)[0];
    // Fixture proxy drops the router as soon as the config is rewritten.
    ctx.proxy.routers = [];
    const result = await emergencyRevoke(ctx.db, ctx.cfg, ctx.manager, [svc.id], 500);
    expect(result.confirmed).toBe(true);
    expect(result.outcomes).toEqual([
      expect.objectContaining({ name: "docs", status: "succeeded" }),
    ]);
    expect(result.operation.kind).toBe("emergency-revoke");
    expect(result.operation.status).toBe("applied");
    const yaml = fs.readFileSync(path.join(ctx.cfg.proxyConfigDir, "traefik-dynamic.yaml"), "utf8");
    expect(yaml).not.toContain("ochotona-docs");
    const updated = listServices(ctx.db)[0];
    expect(updated.revoked).toBe(true);
    expect(updated.status).toBe("revoked");
    expect(updated.revokedAt).toBeTruthy();
  });

  it("never claims revoked-in-proxy when the proxy is unreachable (pending)", async () => {
    await applyService(ctx, "docs");
    const svc = listServices(ctx.db)[0];
    ctx.proxy.reachable = false;
    const result = await emergencyRevoke(ctx.db, ctx.cfg, ctx.manager, [svc.id], 300);
    expect(result.confirmed).toBe(false);
    expect(result.outcomes[0].status).toBe("pending");
    expect(result.outcomes[0].detail).toMatch(/unreachable/i);
    expect(result.operation.status).toBe("failed");
    // Desired state is still revoked and the config write persisted.
    expect(listServices(ctx.db)[0].revoked).toBe(true);
    const yaml = fs.readFileSync(path.join(ctx.cfg.proxyConfigDir, "traefik-dynamic.yaml"), "utf8");
    expect(yaml).not.toContain("ochotona-docs");
  });

  it("reports failed when the proxy is reachable but keeps the router", async () => {
    await applyService(ctx, "docs");
    const svc = listServices(ctx.db)[0];
    // Fixture keeps serving the router: removal is not confirmed.
    const result = await emergencyRevoke(ctx.db, ctx.cfg, ctx.manager, [svc.id], 300);
    expect(result.confirmed).toBe(false);
    expect(result.outcomes[0].status).toBe("failed");
    expect(result.outcomes[0].detail).toMatch(/still observed/);
  });

  it("partial multi-service revoke reports per-service outcomes honestly", async () => {
    await applyService(ctx, "docs");
    await applyService(ctx, "media");
    const [docs, media] = listServices(ctx.db);
    // Fixture only drops one router; the other stays served.
    ctx.proxy.routers = [{ name: "ochotona-media", enabled: true }];
    const result = await emergencyRevoke(ctx.db, ctx.cfg, ctx.manager, [docs.id, media.id], 300);
    expect(result.confirmed).toBe(false);
    const byName = Object.fromEntries(result.outcomes.map((o) => [o.name, o.status]));
    expect(byName).toEqual({ docs: "succeeded", media: "failed" });
    // Both are revoked in desired state; the config excludes both routers.
    expect(listServices(ctx.db).every((s) => s.revoked)).toBe(true);
    const yaml = fs.readFileSync(path.join(ctx.cfg.proxyConfigDir, "traefik-dynamic.yaml"), "utf8");
    expect(yaml).not.toContain("ochotona-docs");
    expect(yaml).not.toContain("ochotona-media");
    expect(result.operation.error).toMatch(/media/);
  });

  it("refuses to revoke unknown, deleted or already-revoked services", async () => {
    await applyService(ctx, "docs");
    const svc = listServices(ctx.db)[0];
    await expect(emergencyRevoke(ctx.db, ctx.cfg, ctx.manager, ["nope"], 100)).rejects.toThrow(/not found/);
    ctx.db.prepare("UPDATE services SET deleted = 1 WHERE id = ?").run(svc.id);
    await expect(emergencyRevoke(ctx.db, ctx.cfg, ctx.manager, [svc.id], 100)).rejects.toThrow(/deleted/);
    ctx.db.prepare("UPDATE services SET deleted = 0 WHERE id = ?").run(svc.id);
    ctx.proxy.routers = [];
    await emergencyRevoke(ctx.db, ctx.cfg, ctx.manager, [svc.id], 300);
    await expect(emergencyRevoke(ctx.db, ctx.cfg, ctx.manager, [svc.id], 100)).rejects.toThrow(/already revoked/);
  });

  it("revocation is distinct from delete: the record stays and is not deleted", async () => {
    await applyService(ctx, "docs");
    const svc = listServices(ctx.db)[0];
    ctx.proxy.routers = [];
    await emergencyRevoke(ctx.db, ctx.cfg, ctx.manager, [svc.id], 300);
    const updated = listServices(ctx.db)[0];
    expect(updated.deleted).toBe(false);
    expect(updated.revoked).toBe(true);
  });
});

describe("recovery (module)", () => {
  let ctx: ReturnType<typeof makeCtx>;
  beforeEach(() => {
    ctx = makeCtx();
  });

  it("requires explicit confirmation and never re-exposes silently", async () => {
    await applyService(ctx, "docs");
    const svc = listServices(ctx.db)[0];
    ctx.proxy.routers = [];
    await emergencyRevoke(ctx.db, ctx.cfg, ctx.manager, [svc.id], 300);
    expect(() => recoverService(ctx.db, svc.id, undefined)).toThrow(/confirmation/i);
    expect(() => recoverService(ctx.db, svc.id, false)).toThrow(/confirmation/i);
    // Still revoked, still not routed.
    expect(listServices(ctx.db)[0].revoked).toBe(true);
  });

  it("recovery clears the flag; re-exposure needs plan/confirm/apply with observation", async () => {
    await applyService(ctx, "docs");
    const svc = listServices(ctx.db)[0];
    ctx.proxy.routers = [];
    await emergencyRevoke(ctx.db, ctx.cfg, ctx.manager, [svc.id], 300);

    const recovered = recoverService(ctx.db, svc.id, true);
    expect(recovered.service!.revoked).toBe(false);
    expect(recovered.service!.status).toBe("draft");
    expect(recovered.operation.kind).toBe("recovery");
    // No silent re-exposure: the persisted config still lacks the router.
    const yamlAfterRecover = fs.readFileSync(path.join(ctx.cfg.proxyConfigDir, "traefik-dynamic.yaml"), "utf8");
    expect(yamlAfterRecover).not.toContain("ochotona-docs");

    // The revoked-then-recovered service reappears as an access-expanding change.
    const plan = computePlan(ctx.db);
    expect(plan.changes).toHaveLength(1);
    expect(plan.changes[0].kind).toBe("change");
    expect(plan.changes[0].accessExpanding).toBe(true);

    ctx.proxy.routers = [{ name: "ochotona-docs", enabled: true }];
    const applied = await applyPlan(ctx.db, ctx.cfg, ctx.manager, plan.confirmToken, 500);
    expect(applied.failed).toBe(false);
    const yaml = fs.readFileSync(path.join(ctx.cfg.proxyConfigDir, "traefik-dynamic.yaml"), "utf8");
    expect(yaml).toContain("ochotona-docs");
    expect(listServices(ctx.db)[0].status).toBe("applied");
  });

  it("refuses recovery of a service that is not revoked", async () => {
    await applyService(ctx, "docs");
    const svc = listServices(ctx.db)[0];
    expect(() => recoverService(ctx.db, svc.id, true)).toThrow(/not revoked/);
  });
});

describe("render and plan interplay", () => {
  it("render excludes revoked services alongside deleted ones", () => {
    const ctx = makeCtx();
    const svc = createService(ctx.db, spec("docs"));
    ctx.db.prepare("UPDATE services SET revoked = 1 WHERE id = ?").run(svc.id);
    const config = renderDynamicConfig(listServices(ctx.db, true));
    expect(config.http.routers).toEqual({});
    expect(config.http.services).toEqual({});
  });

  it("computePlan skips revoked services until recovery", async () => {
    const ctx = makeCtx();
    await applyService(ctx, "docs");
    const svc = listServices(ctx.db)[0];
    ctx.proxy.routers = [];
    await emergencyRevoke(ctx.db, ctx.cfg, ctx.manager, [svc.id], 300);
    // Revoked with unapplied revision: the plan must not re-add routing.
    const plan = computePlan(ctx.db);
    expect(plan.changes).toEqual([]);
  });
});

describe("revoke/recovery API surface", () => {
  const PASSWORD = "correct-horse-battery";
  let app: FastifyInstance;
  let ctx: ReturnType<typeof makeCtx>;
  let cookieHeader: string;

  beforeEach(async () => {
    ctx = makeCtx();
    const cfg: OchotonaConfig = {
      allowNonLocalBinds: false,
      stateDir: ctx.dir,
      dbPath: path.join(ctx.dir, "test.db"),
      proxyConfigDir: ctx.cfg.proxyConfigDir,
      componentsDir: path.join(ctx.dir, "components"),
      backupDir: path.join(ctx.dir, "backups"),
      catalogPath: path.join(ctx.dir, "catalog.json"),
      proxyBind: "127.0.0.1",
      proxyPort: 8080,
      uiBind: "127.0.0.1",
      uiPort: 8317,
      proxyApiBind: "127.0.0.1",
      proxyApiPort: 9317,
    };
    const auth = new AuthManager(ctx.db);
    app = await buildApp({
      cfg,
      db: ctx.db,
      auth,
      traefik: ctx.manager,
      webDist: "/nonexistent",
    });
    const setup = await app.inject({ method: "POST", url: "/api/auth/setup", payload: { password: PASSWORD } });
    cookieHeader = setup.headers["set-cookie"]!.split(";")[0];
  });

  it("requires authentication", async () => {
    const res = await app.inject({ method: "POST", url: "/api/services/x/revoke", payload: { emergency: true } });
    expect(res.statusCode).toBe(401);
  });

  it("requires the explicit emergency intent flag", async () => {
    const svc = createService(ctx.db, spec("docs"));
    const noFlag = await app.inject({
      method: "POST", url: `/api/services/${svc.id}/revoke`, headers: { cookie: cookieHeader }, payload: {},
    });
    expect(noFlag.statusCode).toBe(400);
    expect(noFlag.json().error).toMatch(/emergency/i);
    const wrongFlag = await app.inject({
      method: "POST", url: `/api/services/${svc.id}/revoke`, headers: { cookie: cookieHeader }, payload: { emergency: "yes" },
    });
    expect(wrongFlag.statusCode).toBe(400);
    expect(listServices(ctx.db)[0].revoked).toBe(false);
  });

  it("revokes, records the operation, and surfaces it in revoke-history with outcomes", async () => {
    await applyService(ctx, "docs");
    const svc = listServices(ctx.db)[0];
    ctx.proxy.routers = [];
    const res = await app.inject({
      method: "POST", url: `/api/services/${svc.id}/revoke`, headers: { cookie: cookieHeader },
      payload: { emergency: true },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.confirmed).toBe(true);
    expect(body.outcomes[0].status).toBe("succeeded");

    const history = await app.inject({ method: "GET", url: "/api/revoke-history", headers: { cookie: cookieHeader } });
    expect(history.statusCode).toBe(200);
    const entries = history.json().operations;
    expect(entries).toHaveLength(1);
    expect(entries[0].kind).toBe("emergency-revoke");
    expect(entries[0].status).toBe("applied");
    expect(entries[0].createdAt).toBeTruthy();
    expect(entries[0].observed.outcomes[0].status).toBe("succeeded");
  });

  it("unconfirmed revocation surfaces as 502 with honest per-service records", async () => {
    await applyService(ctx, "docs");
    const svc = listServices(ctx.db)[0];
    ctx.proxy.reachable = false;
    const res = await app.inject({
      method: "POST", url: `/api/services/${svc.id}/revoke`, headers: { cookie: cookieHeader },
      payload: { emergency: true },
    });
    expect(res.statusCode).toBe(502);
    const body = res.json();
    expect(body.confirmed).toBe(false);
    expect(body.outcomes[0].status).toBe("pending");
  });

  it("recovery endpoint requires confirmation and returns to the plan flow", async () => {
    await applyService(ctx, "docs");
    const svc = listServices(ctx.db)[0];
    ctx.proxy.routers = [];
    await app.inject({
      method: "POST", url: `/api/services/${svc.id}/revoke`, headers: { cookie: cookieHeader },
      payload: { emergency: true },
    });
    const noConfirm = await app.inject({
      method: "POST", url: `/api/services/${svc.id}/recover`, headers: { cookie: cookieHeader }, payload: {},
    });
    expect(noConfirm.statusCode).toBe(400);
    expect(listServices(ctx.db)[0].revoked).toBe(true);

    const ok = await app.inject({
      method: "POST", url: `/api/services/${svc.id}/recover`, headers: { cookie: cookieHeader },
      payload: { confirm: true },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().service.revoked).toBe(false);
    // Recovery is visible in the audit history too.
    const history = await app.inject({ method: "GET", url: "/api/revoke-history", headers: { cookie: cookieHeader } });
    const kinds = history.json().operations.map((o: { kind: string }) => o.kind);
    expect(kinds).toContain("recovery");
  });

  it("backup restore after revoke carries the revocation forward and warns", async () => {
    await applyService(ctx, "docs");
    const svc = listServices(ctx.db)[0];
    ctx.proxy.routers = [];
    await app.inject({
      method: "POST", url: `/api/services/${svc.id}/revoke`, headers: { cookie: cookieHeader },
      payload: { emergency: true },
    });
    // Build a pre-revocation backup: temporarily clear the revoked marker in
    // the database, back it up, then revoke again. This emulates a backup
    // taken before the emergency revocation happened.
    ctx.db.prepare("UPDATE services SET revoked = 0, revoked_at = NULL, status = 'applied' WHERE id = ?").run(svc.id);
    const preBackupDir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-prebackup-"));
    const preBackup = createBackup(ctx.db, { ...cfgFor(ctx), backupDir: preBackupDir });
    ctx.db.prepare("UPDATE services SET revoked = 1, status = 'revoked' WHERE id = ?").run(svc.id);

    const res = await app.inject({
      method: "POST", url: "/api/restore", headers: { cookie: cookieHeader },
      payload: { path: preBackup.path, confirm: true },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.warnings.some((w: string) => /carry-forward/i.test(w))).toBe(true);
    expect(body.warnings.some((w: string) => /docs/.test(w))).toBe(true);
    // The restored database keeps the service revoked and the config excludes it.
    const restored = openDb(cfgFor(ctx).dbPath);
    try {
      const docs = restored.prepare("SELECT revoked, status FROM services WHERE name = 'docs'").get() as
        | { revoked: number; status: string }
        | undefined;
      expect(docs?.revoked).toBe(1);
      expect(docs?.status).toBe("revoked");
    } finally {
      restored.close();
    }
    const yaml = fs.readFileSync(path.join(ctx.cfg.proxyConfigDir, "traefik-dynamic.yaml"), "utf8");
    expect(yaml).not.toContain("ochotona-docs");
  });
});

function cfgFor(ctx: ReturnType<typeof makeCtx>): OchotonaConfig {
  return {
    allowNonLocalBinds: false,
    stateDir: ctx.dir,
    dbPath: path.join(ctx.dir, "test.db"),
    proxyConfigDir: ctx.cfg.proxyConfigDir,
    componentsDir: path.join(ctx.dir, "components"),
    backupDir: path.join(ctx.dir, "backups"),
    catalogPath: path.join(ctx.dir, "catalog.json"),
    proxyBind: "127.0.0.1",
    proxyPort: 8080,
    uiBind: "127.0.0.1",
    uiPort: 8317,
    proxyApiBind: "127.0.0.1",
    proxyApiPort: 9317,
  };
}