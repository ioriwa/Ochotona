import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import type { Operation, Plan, PlanChange, Service } from "./types.js";
import { currentRevision } from "./db.js";
import { listServices, markApplied, markPending, ValidationError } from "./services.js";
import { renderDynamicConfigYaml } from "./render.js";
import type { TraefikManager } from "./traefik.js";

/**
 * Change flow: save desired state -> compute an explicit plan -> require a
 * confirmation token for access-changing operations -> apply -> observe the
 * actual proxy state. Desired state, rendered projection, and enforced state
 * are distinct; only observation may mark something applied.
 */

const TOKEN_TTL_MS = 10 * 60 * 1000;

function planPayload(plan: Omit<Plan, "confirmToken" | "tokenExpiresAt">): string {
  return JSON.stringify(plan);
}

/**
 * Confirmation tokens are server-side, single-use, and bound to the exact
 * plan payload. A stateless HMAC token would need to carry its own expiry
 * claim, which cannot be verified without a second source of truth.
 */
export function computePlan(db: Database.Database): Plan {
  const services = listServices(db, true);
  const rev = currentRevision(db);
  const changes: PlanChange[] = [];
  const refusals: string[] = [];

  for (const svc of services) {
    const unapplied = svc.desiredRevision !== (svc.appliedRevision ?? -1);
    if (!unapplied && !svc.deleted) continue;
    // A revoked service stays out of the plan until an explicit recovery:
    // its routing removal is authoritative and must not be re-planned as a
    // silent re-add.
    if (svc.revoked) continue;
    if (svc.deleted) {
      if (svc.appliedRevision !== null) {
        changes.push({
          kind: "remove",
          serviceId: svc.id,
          name: svc.spec.name,
          detail: `Remove proxy router and backend for '${svc.spec.name}'`,
          accessExpanding: false,
        });
      }
      continue;
    }
    const detail = `${svc.spec.upstream.protocol}://${svc.spec.upstream.host}:${svc.spec.upstream.port} served at ${svc.spec.name}.ochotona.local (local only)`;
    if (svc.appliedRevision === null) {
      changes.push({
        kind: "add",
        serviceId: svc.id,
        name: svc.spec.name,
        detail,
        accessExpanding: true, // a new local route is new reachability
      });
    } else {
      changes.push({
        kind: "change",
        serviceId: svc.id,
        name: svc.spec.name,
        detail: `Update routing for '${svc.spec.name}': ${detail}`,
        accessExpanding: true,
      });
    }
    if (svc.spec.reachability !== "local") {
      refusals.push(
        `Service '${svc.spec.name}' requests reachability '${svc.spec.reachability}' which this installation cannot enforce.`,
      );
    }
  }

  const base = {
    desiredRevision: rev,
    changes,
    refusals,
    accessExpanding: changes.some((c) => c.accessExpanding),
  };
  const expiresAtMs = Date.now() + TOKEN_TTL_MS;
  const token = crypto.randomBytes(32).toString("hex");
  db.prepare(
    "INSERT INTO confirm_tokens (token, payload_json, expires_at, used) VALUES (?, ?, ?, 0)",
  ).run(token, planPayload(base), expiresAtMs);
  // Bound cleanup of expired tokens; safe to run on every plan.
  db.prepare("DELETE FROM confirm_tokens WHERE expires_at < ? OR used = 1").run(
    Date.now() - TOKEN_TTL_MS,
  );
  return {
    ...base,
    confirmToken: token,
    tokenExpiresAt: new Date(expiresAtMs).toISOString(),
  };
}

export type PlanPayload = Omit<Plan, "confirmToken" | "tokenExpiresAt">;

export function verifyConfirmToken(
  db: Database.Database,
  token: string,
): { ok: true; plan: PlanPayload } | { ok: false; reason: string } {
  if (!token) return { ok: false, reason: "Confirmation token is required" };
  const row = db
    .prepare("SELECT payload_json, expires_at, used FROM confirm_tokens WHERE token = ?")
    .get(token) as { payload_json: string; expires_at: number; used: number } | undefined;
  if (!row) return { ok: false, reason: "Invalid confirmation token" };
  if (row.used === 1) return { ok: false, reason: "Confirmation token already used" };
  if (Date.now() > row.expires_at) {
    db.prepare("DELETE FROM confirm_tokens WHERE token = ?").run(token);
    return { ok: false, reason: "Confirmation token expired; create a fresh plan" };
  }
  return { ok: true, plan: JSON.parse(row.payload_json) as PlanPayload };
}

function consumeToken(db: Database.Database, token: string): void {
  db.prepare("UPDATE confirm_tokens SET used = 1 WHERE token = ?").run(token);
}

export interface ApplyResult {
  operation: Operation;
  plan: PlanPayload;
  observedRouters: { name: string; enabled: boolean }[];
  failed: boolean;
  error: string | null;
}

export async function applyPlan(
  db: Database.Database,
  cfg: { proxyConfigDir: string },
  manager: TraefikManager,
  token: string,
  observeTimeoutMs = 10000,
): Promise<ApplyResult> {
  const verdict = verifyConfirmToken(db, token);
  if (!verdict.ok) {
    throw new ValidationError(verdict.reason);
  }
  const plan = verdict.plan;
  // Token-kind guard (review-5 R5-2): a component-update token is not a
  // service-apply token. Refuse without consuming it, so the legitimate
  // flow can still use its own token.
  if ((plan as { kind?: string }).kind === "component-update") {
    throw new ValidationError(
      "Token is a component-update plan, not a service-apply plan; use /api/updates/apply (token was not consumed)",
    );
  }
  if (plan.desiredRevision !== currentRevision(db)) {
    throw new ValidationError(
      "Desired state changed after the plan was created; create a fresh plan",
    );
  }

  const opId = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO operations (id, kind, status, plan_json, observed_json, error, created_at, finished_at)
     VALUES (?, 'apply', 'planned', ?, NULL, NULL, ?, NULL)`,
  ).run(opId, JSON.stringify(plan), now);

  const services = listServices(db, true);
  const yaml = renderDynamicConfigYaml(services);
  const target = path.join(cfg.proxyConfigDir, "traefik-dynamic.yaml");
  // Atomic write: temp file + rename, so the proxy never reads a partial config.
  const tmp = target + ".tmp";
  fs.writeFileSync(tmp, yaml);
  fs.renameSync(tmp, target);

  // Observe actual proxy state; do not assume the write was enforced.
  const touchedIds = plan.changes.map((c) => c.serviceId);
  markPending(db, touchedIds);
  let observed: { name: string; enabled: boolean }[] = [];
  let failed = false;
  let error: string | null = null;

  const expectedNames = services
    .filter((s) => !s.deleted && !s.revoked)
    .map((s) => `ochotona-${s.spec.name}`)
    .sort();

  const deadline = Date.now() + observeTimeoutMs;
  let converged = false;
  while (Date.now() < deadline) {
    observed = await manager.observeRouters();
    const observedNames = observed.filter((r) => r.enabled).map((r) => r.name).sort();
    if (
      (JSON.stringify(observedNames) === JSON.stringify(expectedNames) &&
        observed.length > 0) || // proxy must actually be reachable to converge
      (expectedNames.length === 0 && observed.length === 0)
    ) {
      converged = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 400));
  }

  const health = await manager.health();
  if (!health.reachable) {
    failed = true;
    error = `Proxy configuration written but the proxy API is unreachable: ${health.detail}. Configuration is persisted and will be re-checked; nothing is reported as applied without observation.`;
  } else if (!converged) {
    failed = true;
    const missing = expectedNames.filter(
      (n) => !observed.some((r) => r.name === n && r.enabled),
    );
    error = `Proxy API reachable but observed routers do not match desired state. Missing/disabled: ${missing.join(", ") || "none"}.`;
  }

  const rev = plan.desiredRevision;
  for (const change of plan.changes) {
    markApplied(db, change.serviceId, rev, failed ? error ?? "apply failed" : undefined);
  }
  // Services that are already applied keep their status unless they errored.
  if (failed) {
    for (const svc of services) {
      if (!touchedIds.includes(svc.id) && svc.status === "pending") {
        markApplied(db, svc.id, svc.appliedRevision ?? 0, error ?? undefined);
      }
    }
  }

  const finishedAt = new Date().toISOString();
  consumeToken(db, token);
  db.prepare(
    "UPDATE operations SET status = ?, observed_json = ?, error = ?, finished_at = ? WHERE id = ?",
  ).run(
    failed ? "failed" : "applied",
    JSON.stringify({ observed, health }),
    error,
    finishedAt,
    opId,
  );
  const op = db.prepare("SELECT * FROM operations WHERE id = ?").get(opId) as {
    id: string; kind: string; status: string; plan_json: string | null;
    observed_json: string | null; error: string | null; created_at: string; finished_at: string | null;
  };
  return {
    operation: {
      id: op.id, kind: "apply", status: op.status as Operation["status"],
      planJson: op.plan_json, observedJson: op.observed_json, error: op.error,
      createdAt: op.created_at, finishedAt: op.finished_at,
    },
    plan,
    observedRouters: observed,
    failed,
    error,
  };
}