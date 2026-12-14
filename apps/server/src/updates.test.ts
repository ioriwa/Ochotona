import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import { openDb } from "./db.js";
import { AuthManager } from "./auth.js";
import { buildApp } from "./app.js";
import { applyUpdatePlan, createUpdatePlan, updateHistory } from "./updates.js";
import type { TraefikManager } from "./traefik.js";
import type { OchotonaConfig } from "./config.js";

const DIGEST_A = "a".repeat(64);
const DIGEST_B = "b".repeat(64);
const DIGEST_C = "c".repeat(64);
const DIGEST_D = "d".repeat(64);
const DIGEST_E = "e".repeat(64);

const TRAEFIK_URL = (v: string) =>
  `https://github.com/traefik/traefik/releases/download/v${v}/traefik_v${v}_linux_amd64.tar.gz`;

function fixtureCatalog() {
  return {
    catalogVersion: 1,
    revision: "test.1",
    generatedAt: "2026-12-14T00:00:00Z",
    components: {
      traefik: {
        "3.8.1": {
          status: "qualified",
          qualification: "catalog/qualification/traefik-3.8.1.json",
          platforms: { linux_amd64: { url: TRAEFIK_URL("3.8.1"), sha256: DIGEST_A } },
          group: "local-proxy",
          constraints: { minAppVersion: "0.1.0" },
        },
        "3.8.2": {
          status: "qualified",
          qualification: "catalog/qualification/traefik-3.8.2.json",
          platforms: { linux_amd64: { url: TRAEFIK_URL("3.8.2"), sha256: DIGEST_B } },
          group: "local-proxy",
          constraints: { minAppVersion: "0.1.0" },
        },
        "3.9.0": {
          status: "candidate",
          platforms: { linux_amd64: { url: TRAEFIK_URL("3.9.0"), sha256: DIGEST_C } },
        },
        "3.99.0": {
          status: "withheld",
          withheldReason: "synthetic withheld fixture",
          platforms: { linux_amd64: { url: TRAEFIK_URL("3.99.0"), sha256: DIGEST_D } },
        },
      },
      sidecar: {
        "3.8.2": {
          status: "qualified",
          qualification: "catalog/qualification/sidecar-3.8.2.json",
          platforms: { linux_amd64: { url: TRAEFIK_URL("3.8.2"), sha256: DIGEST_E } },
          group: "local-proxy",
        },
      },
    },
    groups: { "local-proxy": ["traefik", "sidecar"] },
  };
}

interface Ctx {
  app: FastifyInstance;
  db: Database.Database;
  cfg: OchotonaConfig;
  dir: string;
  catalogPath: string;
  manager: {
    getMode: () => "process" | "external";
    stop: () => void;
    start: (artifact: { version: string; url: string; sha256: string; platform: string }) => Promise<unknown>;
    health: () => Promise<{ reachable: boolean; detail: string; checkedAt: string }>;
    observeRouters: () => Promise<{ name: string; enabled: boolean }[]>;
    getComponent: () => null;
    stopCalls: number;
    startCalls: { version: string; sha256: string }[];
    reachable: boolean;
  };
}

async function makeCtx(mode: "process" | "external" = "process"): Promise<Ctx> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-updates-"));
  const catalogPath = path.join(dir, "catalog.json");
  fs.writeFileSync(catalogPath, JSON.stringify(fixtureCatalog(), null, 2) + "\n");
  const cfg: OchotonaConfig = {
    stateDir: dir,
    dbPath: path.join(dir, "ochotona.db"),
    proxyConfigDir: path.join(dir, "traefik"),
    componentsDir: path.join(dir, "components"),
    backupDir: path.join(dir, "backups"),
    catalogPath,
    proxyBind: "127.0.0.1",
    proxyPort: 8080,
    uiBind: "127.0.0.1",
    uiPort: 8317,
    proxyApiBind: "127.0.0.1",
    proxyApiPort: 9317,
  };
  fs.mkdirSync(cfg.proxyConfigDir, { recursive: true });
  fs.writeFileSync(path.join(cfg.proxyConfigDir, "traefik-dynamic.yaml"), "http:\n  routers: {}\n");
  const db = openDb(cfg.dbPath);
  const auth = new AuthManager(db);
  const manager = {
    getMode: () => mode,
    stopCalls: 0,
    startCalls: [] as { version: string; sha256: string }[],
    reachable: true,
    stop() { this.stopCalls++; },
    async start(artifact: { version: string; sha256: string }) {
      this.startCalls.push({ version: artifact.version, sha256: artifact.sha256 });
    },
    async health() {
      return {
        reachable: this.reachable,
        detail: this.reachable ? "api reachable, version fixture" : "unreachable (fixture)",
        checkedAt: new Date().toISOString(),
      };
    },
    async observeRouters() { return []; },
    getComponent: () => null,
  };
  const app = await buildApp({
    cfg, db, auth,
    traefik: manager as unknown as TraefikManager,
    webDist: "/nonexistent",
  });
  return { app, db, cfg, dir, catalogPath, manager } as unknown as Ctx;
}

function writeCatalog(ctx: Ctx, catalog: unknown): void {
  fs.writeFileSync(ctx.catalogPath, JSON.stringify(catalog, null, 2) + "\n");
  // Drop the load-time cache so the rewritten catalog is re-read, not cached.
  const cache = ctx.catalogPath.replace(/\.json$/, ".cache.json");
  if (fs.existsSync(cache)) fs.rmSync(cache);
}

function plantCachedArtifact(ctx: Ctx, version: string, digest: string): void {
  const dir = path.join(ctx.cfg.componentsDir, "traefik");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `traefik-${version}`), "fixture-binary\n");
  fs.writeFileSync(path.join(dir, `traefik-${version}.sha256`), digest + "\n");
}

function installBaseline(ctx: Ctx): void {
  ctx.db
    .prepare(
      `INSERT INTO components (name, version, artifact_digest, state, installed_at, state_path)
       VALUES ('traefik', '3.8.1', ?, 'running', ?, ?)`,
    )
    .run(DIGEST_A, new Date().toISOString(), ctx.cfg.proxyConfigDir);
}

async function login(app: FastifyInstance): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/auth/setup", payload: { password: "fixture-password" } });
  expect(res.statusCode).toBe(200);
  return res.headers["set-cookie"]!.split(";")[0];
}

describe("component-update lifecycle (offline, fixture catalog)", () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await makeCtx();
  });

  it("exposes the catalog with qualification status, installed version and constraints (L1)", async () => {
    installBaseline(ctx);
    const cookie = await login(ctx.app);
    const res = await ctx.app.inject({ method: "GET", url: "/api/catalog", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.catalog.available).toBe(true);
    expect(body.catalog.revision).toBe("test.1");
    const traefik = body.components.find((c: { name: string }) => c.name === "traefik");
    expect(traefik.installed.version).toBe("3.8.1");
    expect(traefik.installed.artifactDigest).toBe(DIGEST_A);
    const byVersion = Object.fromEntries(traefik.versions.map((v: { version: string }) => [v.version, v]));
    expect(byVersion["3.8.1"].status).toBe("qualified");
    expect(byVersion["3.8.2"].status).toBe("qualified");
    expect(byVersion["3.99.0"].status).toBe("withheld");
    expect(byVersion["3.99.0"].withheldReason).toMatch(/withheld fixture/);
    expect(byVersion["3.9.0"].status).toBe("candidate");
    expect(byVersion["3.8.2"].constraints.minAppVersion).toBe("0.1.0");
    expect(byVersion["3.8.2"].group).toBe("local-proxy");
    // Digests are exposed, catalog-controlled URLs are not.
    expect(byVersion["3.8.2"].platforms[0].sha256).toBe(DIGEST_B);
    expect(JSON.stringify(byVersion["3.8.2"])).not.toContain("github.com");
  });

  it("requires authentication for catalog and update routes", async () => {
    for (const url of ["/api/catalog", "/api/updates/history"]) {
      const res = await ctx.app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(401);
    }
    const res = await ctx.app.inject({ method: "POST", url: "/api/updates/plan", payload: {} });
    expect(res.statusCode).toBe(401);
  });

  it("plans a qualified candidate with digest, constraints and group members (L2)", async () => {
    installBaseline(ctx);
    const cookie = await login(ctx.app);
    const res = await ctx.app.inject({
      method: "POST", url: "/api/updates/plan", headers: { cookie },
      payload: { component: "traefik", version: "3.8.2", platform: "linux_amd64" },
    });
    expect(res.statusCode).toBe(200);
    const plan = res.json();
    expect(plan.kind).toBe("component-update");
    expect(plan.fromVersion).toBe("3.8.1");
    expect(plan.toVersion).toBe("3.8.2");
    expect(plan.artifactDigest).toBe(DIGEST_B);
    expect(plan.catalogRevision).toBe("test.1");
    expect(plan.constraints.appVersionSatisfiesMin).toBe(true);
    expect(plan.constraints.appVersionSatisfiesMax).toBe(true);
    expect(plan.group.name).toBe("local-proxy");
    expect(plan.group.members).toEqual(["traefik", "sidecar"]);
    expect(plan.group.memberStatuses.sidecar).toBe("qualified");
    expect(plan.confirmToken).toBeTruthy();
  });

  it("refuses withheld, candidate and unknown versions with recorded refusals (L2)", async () => {
    const cookie = await login(ctx.app);
    const cases: [string, RegExp][] = [
      ["3.99.0", /withheld/],
      ["3.9.0", /candidate|qualified/],
      ["1.2.3", /not in catalog/],
    ];
    for (const [version, pattern] of cases) {
      const res = await ctx.app.inject({
        method: "POST", url: "/api/updates/plan", headers: { cookie },
        payload: { component: "traefik", version },
      });
      expect(res.statusCode, version).toBe(409);
      expect(res.json().error, version).toMatch(pattern);
    }
    // Every refusal is recorded; none created a token or touched state.
    const history = updateHistory(ctx.db);
    expect(history).toHaveLength(3);
    expect(history.every((h) => h.status === "refused")).toBe(true);
    const tokens = ctx.db.prepare("SELECT COUNT(*) AS n FROM confirm_tokens").get() as { n: number };
    expect(tokens.n).toBe(0);
  });

  it("refuses a plan when a coupled-group member is not qualified", async () => {
    const catalog = fixtureCatalog();
    (catalog.components.sidecar["3.8.2"] as { status: string }).status = "withheld";
    (catalog.components.sidecar["3.8.2"] as Record<string, unknown>).withheldReason = "fixture group test";
    writeCatalog(ctx, catalog);
    const cookie = await login(ctx.app);
    const res = await ctx.app.inject({
      method: "POST", url: "/api/updates/plan", headers: { cookie },
      payload: { component: "traefik", version: "3.8.2" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/coupled group/);
    expect(updateHistory(ctx.db)[0].status).toBe("refused");
  });

  it("applies a confirmed plan, preserves service state, records history (L3)", async () => {
    installBaseline(ctx);
    plantCachedArtifact(ctx, "3.8.2", DIGEST_B);
    const cookie = await login(ctx.app);
    // A service with applied desired state must survive the update untouched.
    const created = await ctx.app.inject({
      method: "POST", url: "/api/services", headers: { cookie },
      payload: { spec: { name: "docs", upstream: { host: "10.0.0.5", port: 3000 } } },
    });
    expect(created.statusCode).toBe(201);
    const plan = await ctx.app.inject({
      method: "POST", url: "/api/updates/plan", headers: { cookie },
      payload: { component: "traefik", version: "3.8.2" },
    }).then((r) => r.json());

    const dynBefore = fs.readFileSync(path.join(ctx.cfg.proxyConfigDir, "traefik-dynamic.yaml"), "utf8");
    const servicesBefore = ctx.db.prepare("SELECT id, name, desired_revision, applied_revision, deleted FROM services").all();

    const res = await ctx.app.inject({
      method: "POST", url: "/api/updates/apply", headers: { cookie },
      payload: { confirmToken: plan.confirmToken },
    });
    expect(res.statusCode).toBe(200);
    const result = res.json().result;
    expect(result.status).toBe("applied");
    expect(result.fromVersion).toBe("3.8.1");
    expect(result.toVersion).toBe("3.8.2");
    expect(result.observed.healthReachable).toBe(true);

    // Component reference updated; old child stopped, new one started.
    const component = ctx.db.prepare("SELECT * FROM components WHERE name = 'traefik'").get() as { version: string; artifact_digest: string; state: string };
    expect(component.version).toBe("3.8.2");
    expect(component.artifact_digest).toBe(DIGEST_B);
    expect(ctx.manager.stopCalls).toBe(1);
    expect(ctx.manager.startCalls).toEqual([{ version: "3.8.2", sha256: DIGEST_B }]);

    // Desired state and persisted data preserved: services untouched, no
    // deletion/recreation, dynamic configuration not rewritten.
    const servicesAfter = ctx.db.prepare("SELECT id, name, desired_revision, applied_revision, deleted FROM services").all();
    expect(servicesAfter).toEqual(servicesBefore);
    expect(fs.readFileSync(path.join(ctx.cfg.proxyConfigDir, "traefik-dynamic.yaml"), "utf8")).toBe(dynBefore);

    // Update history records the applied update.
    const history = updateHistory(ctx.db);
    expect(history).toHaveLength(1);
    expect(history[0].status).toBe("applied");
    expect(history[0].toVersion).toBe("3.8.2");
    expect(history[0].artifactDigest).toBe(DIGEST_B);
  });

  it("refuses a stale (already used) confirm token", async () => {
    installBaseline(ctx);
    plantCachedArtifact(ctx, "3.8.2", DIGEST_B);
    const cookie = await login(ctx.app);
    const plan = await ctx.app.inject({
      method: "POST", url: "/api/updates/plan", headers: { cookie },
      payload: { component: "traefik", version: "3.8.2" },
    }).then((r) => r.json());
    const first = await ctx.app.inject({
      method: "POST", url: "/api/updates/apply", headers: { cookie },
      payload: { confirmToken: plan.confirmToken },
    });
    expect(first.statusCode).toBe(200);
    const second = await ctx.app.inject({
      method: "POST", url: "/api/updates/apply", headers: { cookie },
      payload: { confirmToken: plan.confirmToken },
    });
    expect(second.statusCode).toBe(400);
    expect(second.json().error).toMatch(/already used/);
    // The installation did not move a second time.
    expect(ctx.manager.startCalls).toHaveLength(1);
  });

  it("refuses at apply time when the candidate is no longer qualified", async () => {
    installBaseline(ctx);
    plantCachedArtifact(ctx, "3.8.2", DIGEST_B);
    const cookie = await login(ctx.app);
    const plan = await ctx.app.inject({
      method: "POST", url: "/api/updates/plan", headers: { cookie },
      payload: { component: "traefik", version: "3.8.2" },
    }).then((r) => r.json());
    // The catalog turns against the candidate between plan and apply.
    const catalog = fixtureCatalog();
    const entry = catalog.components.traefik["3.8.2"] as Record<string, unknown>;
    entry.status = "withheld";
    entry.withheldReason = "re-qualified downward during review";
    writeCatalog(ctx, catalog);

    const res = await ctx.app.inject({
      method: "POST", url: "/api/updates/apply", headers: { cookie },
      payload: { confirmToken: plan.confirmToken },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().result.status).toBe("refused");
    expect(res.json().result.error).toMatch(/withheld/);
    // Fail-closed: nothing was installed, the token is spent.
    const component = ctx.db.prepare("SELECT version FROM components WHERE name = 'traefik'").get() as { version: string };
    expect(component.version).toBe("3.8.1");
    expect(ctx.manager.startCalls).toHaveLength(0);
    const used = ctx.db.prepare("SELECT used FROM confirm_tokens WHERE token = ?").get(plan.confirmToken) as { used: number };
    expect(used.used).toBe(1);
  });

  it("refuses at apply time on a digest mismatch vs the catalog", async () => {
    installBaseline(ctx);
    plantCachedArtifact(ctx, "3.8.2", DIGEST_B);
    const cookie = await login(ctx.app);
    const plan = await ctx.app.inject({
      method: "POST", url: "/api/updates/plan", headers: { cookie },
      payload: { component: "traefik", version: "3.8.2" },
    }).then((r) => r.json());
    // The catalog digest for the target changes after the plan was made.
    const catalog = fixtureCatalog();
    catalog.components.traefik["3.8.2"].platforms.linux_amd64.sha256 = DIGEST_C;
    writeCatalog(ctx, catalog);

    const res = await ctx.app.inject({
      method: "POST", url: "/api/updates/apply", headers: { cookie },
      payload: { confirmToken: plan.confirmToken },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().result.status).toBe("refused");
    expect(res.json().result.error).toMatch(/digest changed/);
    expect(ctx.manager.startCalls).toHaveLength(0);
    const component = ctx.db.prepare("SELECT version FROM components WHERE name = 'traefik'").get() as { version: string };
    expect(component.version).toBe("3.8.1");
  });

  it("refuses at apply time on coupled-group inconsistency", async () => {
    installBaseline(ctx);
    plantCachedArtifact(ctx, "3.8.2", DIGEST_B);
    const cookie = await login(ctx.app);
    const plan = await ctx.app.inject({
      method: "POST", url: "/api/updates/plan", headers: { cookie },
      payload: { component: "traefik", version: "3.8.2" },
    }).then((r) => r.json());
    // A group member loses qualification after the plan.
    const catalog = fixtureCatalog();
    const sidecar = catalog.components.sidecar["3.8.2"] as Record<string, unknown>;
    sidecar.status = "withheld";
    sidecar.withheldReason = "group member withdrew";
    writeCatalog(ctx, catalog);

    const res = await ctx.app.inject({
      method: "POST", url: "/api/updates/apply", headers: { cookie },
      payload: { confirmToken: plan.confirmToken },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().result.status).toBe("refused");
    expect(res.json().result.error).toMatch(/coupled group/);
    expect(ctx.manager.startCalls).toHaveLength(0);
  });

  it("reports honestly when the proxy is unreachable after the swap (no fake applied)", async () => {
    installBaseline(ctx);
    plantCachedArtifact(ctx, "3.8.2", DIGEST_B);
    ctx.manager.reachable = false;
    // Direct module call with a short observation window (the HTTP route
    // uses the production default timeout).
    const plan = await createUpdatePlan(ctx.db, ctx.cfg, { component: "traefik", version: "3.8.2" });
    const result = await applyUpdatePlan(
      ctx.db, ctx.cfg, ctx.manager as unknown as TraefikManager, plan.confirmToken, 50,
    );
    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/unreachable/);
    // The record is flagged, not claimed running.
    const component = ctx.db.prepare("SELECT state FROM components WHERE name = 'traefik'").get() as { state: string };
    expect(component.state).toBe("error");
    const history = updateHistory(ctx.db);
    expect(history[0].status).toBe("failed");
  });

  it("records the selection in external (digest-pinned container) mode", async () => {
    const extCtx = await makeCtx("external");
    installBaseline(extCtx);
    plantCachedArtifact(extCtx, "3.8.2", DIGEST_B);
    const cookie = await login(extCtx.app);
    const plan = await extCtx.app.inject({
      method: "POST", url: "/api/updates/plan", headers: { cookie },
      payload: { component: "traefik", version: "3.8.2" },
    }).then((r) => r.json());
    const res = await extCtx.app.inject({
      method: "POST", url: "/api/updates/apply", headers: { cookie },
      payload: { confirmToken: plan.confirmToken },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().result.status).toBe("applied");
    // No process was stopped/started; the selection file records the move.
    expect(extCtx.manager.stopCalls).toBe(0);
    expect(extCtx.manager.startCalls).toHaveLength(0);
    const selection = JSON.parse(
      fs.readFileSync(path.join(extCtx.cfg.componentsDir, "selection.json"), "utf8"),
    );
    expect(selection.version).toBe("3.8.2");
    expect(selection.artifactDigest).toBe(DIGEST_B);
    const component = extCtx.db.prepare("SELECT version, state FROM components WHERE name = 'traefik'").get() as { version: string; state: string };
    expect(component.version).toBe("3.8.2");
    expect(component.state).toBe("installed");
  });

  it("works fully offline from committed catalog and cached artifact (L4)", async () => {
    // No network stubbing needed: the happy path above only reads the
    // fixture catalog file and the planted cache. This test verifies the
    // module-level refusal when the artifact is absent and fetching fails
    // (simulating no network), without ever touching a real endpoint.
    installBaseline(ctx);
    const plan = await createUpdatePlan(ctx.db, ctx.cfg, { component: "traefik", version: "3.8.2" });
    const result = await applyUpdatePlan(
      ctx.db, ctx.cfg, ctx.manager as unknown as TraefikManager, plan.confirmToken, 50,
      () => { throw new Error("network disabled in test"); },
    );
    expect(result.status).toBe("refused");
    expect(result.error).toMatch(/not in the verified local cache/);
    const component = ctx.db.prepare("SELECT version FROM components WHERE name = 'traefik'").get() as { version: string };
    expect(component.version).toBe("3.8.1");
  });

  it("refuses plans and apply when the catalog is unavailable (L4)", async () => {
    fs.rmSync(ctx.catalogPath);
    const cache = ctx.catalogPath.replace(/\.json$/, ".cache.json");
    if (fs.existsSync(cache)) fs.rmSync(cache);
    const cookie = await login(ctx.app);
    const plan = await ctx.app.inject({
      method: "POST", url: "/api/updates/plan", headers: { cookie },
      payload: { component: "traefik", version: "3.8.2" },
    });
    expect(plan.statusCode).toBe(409);
    expect(plan.json().error).toMatch(/catalog unavailable/);
    const exposure = await ctx.app.inject({ method: "GET", url: "/api/catalog", headers: { cookie } });
    expect(exposure.json().catalog.available).toBe(false);
  });
});