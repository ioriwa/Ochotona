import fs from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import staticPlugin from "@fastify/static";
import type Database from "better-sqlite3";
import type { OchotonaConfig } from "./config.js";
import { APP_VERSION, nonLoopbackBindEntries } from "./config.js";
import { AuthManager, SESSION_COOKIE } from "./auth.js";
import {
  createService,
  deleteService,
  getService,
  listServices,
  updateService,
  validateSpec,
  ValidationError,
} from "./services.js";
import { computePlan, applyPlan } from "./apply.js";
import {
  exposeCatalog,
  createUpdatePlan,
  applyUpdatePlan,
  updateHistory,
  UpdateRefusal,
} from "./updates.js";
import { currentRevision } from "./db.js";
import { createBackup, validateBackupArchive, restoreBackup } from "./backup.js";
import type { TraefikManager } from "./traefik.js";
import type { ProductState } from "./types.js";

export interface AppDeps {
  cfg: OchotonaConfig;
  db: Database.Database;
  auth: AuthManager;
  traefik: TraefikManager;
  /** Optional static UI directory to serve. */
  webDist?: string;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { cfg, db, auth, traefik } = deps;
  const app = Fastify({ logger: false });
  await app.register(cookie);

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ValidationError) {
      reply.code(400).send({ error: err.message });
    } else {
      req.log.error(err);
      reply.code(500).send({ error: "Internal error" });
    }
  });

  // --- auth routes (unauthenticated by design) ---
  app.get("/api/auth/status", async (req) => ({
    setupComplete: auth.isSetupComplete(),
    authenticated: auth.isAuthenticated(
      (reqCookie(req.headers.cookie)) ?? undefined,
    ),
    appVersion: APP_VERSION,
  }));

  app.post("/api/auth/setup", async (req, reply) => {
    if (auth.isSetupComplete()) {
      return reply.code(409).send({ error: "Admin account already configured" });
    }
    const body = req.body as { password?: string };
    try {
      auth.setupAdmin(body.password ?? "");
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
    const token = auth.login(body.password!);
    setSessionCookie(reply, token!);
    return { ok: true };
  });

  app.post("/api/auth/login", async (req, reply) => {
    const body = req.body as { password?: string };
    const token = auth.login(body.password ?? "");
    if (!token) {
      return reply.code(401).send({ error: "Invalid credentials" });
    }
    setSessionCookie(reply, token);
    return { ok: true };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    auth.logout(reqCookie(req.headers.cookie) ?? "");
    reply.clearCookie(SESSION_COOKIE);
    return { ok: true };
  });

  // --- authentication gate for everything else ---
  app.addHook("preHandler", async (req, reply) => {
    if (!req.url.startsWith("/api/")) return;
    if (req.url.startsWith("/api/auth/")) return;
    if (!auth.isAuthenticated(reqCookie(req.headers.cookie) ?? undefined)) {
      return reply.code(401).send({ error: "Authentication required" });
    }
  });

  // --- product state ---
  app.get("/api/state", async (): Promise<ProductState> => {
    const services = listServices(db, true);
    const health = await traefik.health();
    const observedRouters = await traefik.observeRouters();
    const drift: string[] = [];
    const expected = services
      .filter((s) => !s.deleted)
      .map((s) => `ochotona-${s.spec.name}`);
    for (const name of expected) {
      if (!observedRouters.some((r) => r.name === name && r.enabled)) {
        drift.push(`Expected router '${name}' is not observed as enabled on the proxy`);
      }
    }
    for (const r of observedRouters) {
      if (!expected.includes(r.name)) {
        drift.push(`Unexpected Ochotona-owned router '${r.name}' on the proxy`);
      }
    }
    return {
      desiredRevision: currentRevision(db),
      appliedRevision: latestAppliedRevision(db),
      exposure: {
        localOnly: nonLoopbackBindEntries(cfg).length === 0,
        nonLoopbackBinds: nonLoopbackBindEntries(cfg),
      },
      services,
      proxy: {
        component: traefik.getComponent(),
        health,
        observedRouters,
        drift,
      },
      setupComplete: auth.isSetupComplete(),
    };
  });

  // --- services CRUD ---
  app.get("/api/services", async () => ({ services: listServices(db) }));

  app.get("/api/services/:id", async (req, reply) => {
    const svc = getService(db, (req.params as { id: string }).id);
    if (!svc) return reply.code(404).send({ error: "Service not found" });
    return { service: svc };
  });

  app.post("/api/services", async (req, reply) => {
    const spec = validateSpec((req.body as { spec?: unknown })?.spec);
    const svc = createService(db, spec);
    reply.code(201);
    return { service: svc };
  });

  app.put("/api/services/:id", async (req) => {
    const spec = validateSpec((req.body as { spec?: unknown })?.spec);
    return { service: updateService(db, (req.params as { id: string }).id, spec) };
  });

  app.delete("/api/services/:id", async (req) => {
    const svc = deleteService(db, (req.params as { id: string }).id);
    return { service: svc };
  });

  // --- plan / apply ---
  app.get("/api/plan", async () => computePlan(db));

  app.post("/api/apply", async (req, reply) => {
    const body = req.body as { confirmToken?: string };
    if (!body.confirmToken) {
      return reply.code(400).send({ error: "confirmToken is required" });
    }
    const result = await applyPlan(db, cfg, traefik, body.confirmToken);
    // Surface failed applies with 207-style clarity: the operation record is
    // authoritative; HTTP 200 with failed=true would hide it. Use 502.
    if (result.failed) {
      return reply.code(502).send({
        operation: result.operation,
        plan: result.plan,
        observedRouters: result.observedRouters,
        error: result.error,
      });
    }
    return {
      operation: result.operation,
      plan: result.plan,
      observedRouters: result.observedRouters,
    };
  });

  // --- operations history ---
  app.get("/api/operations", async () => {
    const rows = db
      .prepare("SELECT * FROM operations ORDER BY created_at DESC LIMIT 50")
      .all() as {
      id: string; kind: string; status: string; plan_json: string | null;
      observed_json: string | null; error: string | null; created_at: string;
      finished_at: string | null;
    }[];
    return {
      operations: rows.map((r) => ({
        id: r.id, kind: r.kind, status: r.status, error: r.error,
        createdAt: r.created_at, finishedAt: r.finished_at,
      })),
    };
  });

  // --- component-update lifecycle (catalog exposure, plan, apply, history) ---
  app.get("/api/catalog", async () => exposeCatalog(db, cfg));

  app.post("/api/updates/plan", async (req, reply) => {
    const body = req.body as { component?: unknown; version?: unknown; platform?: unknown };
    try {
      return createUpdatePlan(db, cfg, body);
    } catch (err) {
      if (err instanceof UpdateRefusal) {
        return reply.code(409).send({ error: err.message, reasons: err.reasons });
      }
      throw err;
    }
  });

  app.post("/api/updates/apply", async (req, reply) => {
    const body = req.body as { confirmToken?: string };
    if (!body.confirmToken) {
      return reply.code(400).send({ error: "confirmToken is required" });
    }
    try {
      const result = await applyUpdatePlan(db, cfg, traefik, body.confirmToken);
      if (result.status === "refused") {
        return reply.code(409).send({ result });
      }
      if (result.status === "failed") {
        return reply.code(502).send({ result });
      }
      return { result };
    } catch (err) {
      if (err instanceof UpdateRefusal) {
        return reply.code(400).send({ error: err.message, reasons: err.reasons });
      }
      throw err;
    }
  });

  app.get("/api/updates/history", async () => ({ updates: updateHistory(db) }));

  // --- backup / restore ---
  app.post("/api/backup", async () => {
    const result = createBackup(db, cfg);
    return { path: result.path, manifest: result.manifest };
  });

  app.get("/api/backups", async () => {
    if (!fs.existsSync(cfg.backupDir)) return { backups: [] };
    return {
      backups: fs
        .readdirSync(cfg.backupDir)
        .filter((f) => f.endsWith(".tar.gz"))
        .map((f) => ({ name: f, path: path.join(cfg.backupDir, f) })),
    };
  });

  app.post("/api/restore", async (req, reply) => {
    const body = req.body as { path?: string; confirm?: boolean };
    if (!body.path || !body.confirm) {
      return reply
        .code(400)
        .send({ error: "path and confirm=true are required for restore" });
    }
    if (!fs.existsSync(body.path)) {
      return reply.code(404).send({ error: "Backup archive not found" });
    }
    const check = validateBackupArchive(body.path, path.join(cfg.backupDir, `validate-${Date.now()}`));
    if (!check.ok) {
      return reply.code(409).send({ error: "Backup validation failed", reasons: check.reasons });
    }
    const report = restoreBackup(body.path, cfg);
    return {
      ok: true,
      warnings: report.warnings,
      warning: "Restore complete. Restart the application to load the restored state.",
    };
  });

  app.get("/api/health", async () => ({ ok: true, appVersion: APP_VERSION }));

  // --- static UI ---
  const webDist = deps.webDist ?? path.resolve(process.cwd(), "apps/web/dist");
  if (fs.existsSync(webDist)) {
    await app.register(staticPlugin, { root: webDist, prefix: "/" });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) {
        return reply.code(404).send({ error: "Not found" });
      }
      // SPA fallback
      return reply.type("text/html").send(fs.readFileSync(path.join(webDist, "index.html")));
    });
  }

  return app;
}

function reqCookie(header: string | undefined): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === SESSION_COOKIE) return v.join("=");
  }
  return undefined;
}

function setSessionCookie(reply: { header: (name: string, value: string) => void }, token: string): void {
  reply.header(
    "set-cookie",
    `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`,
  );
}

function latestAppliedRevision(db: Database.Database): number | null {
  const row = db
    .prepare("SELECT MAX(applied_revision) AS m FROM services")
    .get() as { m: number | null };
  return row.m ?? null;
}