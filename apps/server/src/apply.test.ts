import { describe, it, expect, beforeEach } from "vitest";
import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb } from "./db.js";
import { createService, markApplied, listServices } from "./services.js";
import { computePlan, applyPlan, verifyConfirmToken, type PlanPayload } from "./apply.js";
import type { TraefikManager } from "./traefik.js";
import type { ObservedRouter } from "./types.js";

function makeCtx() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-apply-"));
  const db = openDb(path.join(dir, "test.db"));
  void (null as PlanPayload | null);
  const cfg = { proxyConfigDir: dir };
  let observed: ObservedRouter[] = [];
  let proxyReachable = true;
  const manager = {
    observeRouters: async () => (proxyReachable ? observed : []),
    health: async () => ({
      reachable: proxyReachable,
      detail: proxyReachable ? "ok" : "down",
      checkedAt: new Date().toISOString(),
    }),
  } as unknown as TraefikManager;
  return { db, cfg, manager, dir, setObserved: (o: ObservedRouter[]) => { observed = o; }, setReachable: (v: boolean) => { proxyReachable = v; } };
}

const spec = {
  name: "docs",
  upstream: { host: "10.0.0.5", port: 3000, protocol: "http" as const },
  reachability: "local" as const,
};

describe("plan", () => {
  let ctx: ReturnType<typeof makeCtx>;
  beforeEach(() => {
    ctx = makeCtx();
  });

  it("empty plan when nothing changed", () => {
    const plan = computePlan(ctx.db);
    expect(plan.changes).toEqual([]);
    expect(plan.accessExpanding).toBe(false);
  });

  it("new service is an access-expanding add", () => {
    createService(ctx.db, spec);
    const plan = computePlan(ctx.db);
    expect(plan.changes).toHaveLength(1);
    expect(plan.changes[0].kind).toBe("add");
    expect(plan.accessExpanding).toBe(true);
  });

  it("applied service without new edits produces no changes", () => {
    const svc = createService(ctx.db, spec);
    markApplied(ctx.db, svc.id, 1);
    expect(computePlan(ctx.db).changes).toEqual([]);
  });

  it("deleted applied service is a removal", () => {
    const svc = createService(ctx.db, spec);
    markApplied(ctx.db, svc.id, 1);
    // soft-delete via raw update to reuse services helpers
    ctx.db.prepare("UPDATE services SET deleted = 1, desired_revision = 2 WHERE id = ?").run(svc.id);
    const plan = computePlan(ctx.db);
    expect(plan.changes[0].kind).toBe("remove");
    expect(plan.accessExpanding).toBe(false);
  });
});

describe("apply", () => {
  let ctx: ReturnType<typeof makeCtx>;
  beforeEach(() => {
    ctx = makeCtx();
  });

  it("applies, writes dynamic config atomically, and observes convergence", async () => {
    const svc = createService(ctx.db, spec);
    const plan = computePlan(ctx.db);
    ctx.setObserved([{ name: "ochotona-docs", enabled: true }]);
    const result = await applyPlan(ctx.db, ctx.cfg, ctx.manager, plan.confirmToken, 2000);
    expect(result.failed).toBe(false);
    expect(result.operation.status).toBe("applied");
    const yaml = fs.readFileSync(path.join(ctx.cfg.proxyConfigDir, "traefik-dynamic.yaml"), "utf8");
    expect(yaml).toContain("ochotona-docs");
    expect(listServices(ctx.db)[0].status).toBe("applied");
    expect(listServices(ctx.db)[0].appliedRevision).toBe(svc.desiredRevision);
  });

  it("rejects an invalid confirm token", async () => {
    createService(ctx.db, spec);
    computePlan(ctx.db);
    await expect(
      applyPlan(ctx.db, ctx.cfg, ctx.manager, "deadbeef", 100),
    ).rejects.toThrow(/Invalid confirmation token/);
  });

  it("rejects a token whose revision is stale", async () => {
    const svc = createService(ctx.db, spec);
    const plan = computePlan(ctx.db);
    // Change desired state after planning.
    ctx.db.prepare("UPDATE services SET desired_revision = desired_revision + 1 WHERE id = ?").run(svc.id);
    ctx.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('desired_revision', '2')").run();
    await expect(
      applyPlan(ctx.db, ctx.cfg, ctx.manager, plan.confirmToken, 100),
    ).rejects.toThrow(/changed after the plan|fresh plan/);
  });

  it("reports failure without claiming applied state when proxy is unreachable", async () => {
    createService(ctx.db, spec);
    const plan = computePlan(ctx.db);
    ctx.setReachable(false);
    const result = await applyPlan(ctx.db, ctx.cfg, ctx.manager, plan.confirmToken, 600);
    expect(result.failed).toBe(true);
    expect(result.operation.status).toBe("failed");
    const service = listServices(ctx.db)[0];
    expect(service.status).toBe("error");
    expect(service.appliedRevision).toBeNull();
    // Config was still persisted for reconciliation.
    expect(fs.existsSync(path.join(ctx.cfg.proxyConfigDir, "traefik-dynamic.yaml"))).toBe(true);
  });

  it("does not converge when observed routers do not match", async () => {
    createService(ctx.db, spec);
    const plan = computePlan(ctx.db);
    ctx.setObserved([{ name: "ochotona-other", enabled: true }]);
    const result = await applyPlan(ctx.db, ctx.cfg, ctx.manager, plan.confirmToken, 600);
    expect(result.failed).toBe(true);
    expect(result.error).toMatch(/do not match desired state/);
  });

  it("expired token is rejected", async () => {
    createService(ctx.db, spec);
    const plan = computePlan(ctx.db);
    ctx.db.prepare("UPDATE confirm_tokens SET expires_at = ? WHERE token = ?").run(
      Date.now() - 1000,
      plan.confirmToken,
    );
    const verdict = verifyConfirmToken(ctx.db, plan.confirmToken);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toMatch(/expired/);
  });

  it("tokens are single-use", async () => {
    createService(ctx.db, spec);
    const plan = computePlan(ctx.db);
    ctx.setObserved([{ name: "ochotona-docs", enabled: true }]);
    const first = await applyPlan(ctx.db, ctx.cfg, ctx.manager, plan.confirmToken, 1000);
    expect(first.failed).toBe(false);
    await expect(
      applyPlan(ctx.db, ctx.cfg, ctx.manager, plan.confirmToken, 100),
    ).rejects.toThrow(/already used/);
  });
});