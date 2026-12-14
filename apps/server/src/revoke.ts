import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import type { Operation, Service } from "./types.js";
import { nextRevision } from "./db.js";
import {
  clearRevoked,
  getService,
  listServices,
  markRevoked,
  ValidationError,
} from "./services.js";
import { renderDynamicConfigYaml } from "./render.js";
import type { TraefikManager } from "./traefik.js";

/**
 * Local emergency revocation.
 *
 * Revocation removes a service's routing from the rendered proxy
 * configuration immediately — without the plan/confirm round-trip, because an
 * emergency action must not wait for a confirmation exchange — and then
 * observes the proxy to report which removals actually took effect. Nothing
 * is reported as revoked-in-proxy without observation; an unreachable proxy
 * yields an honest pending outcome, never an assumed success.
 *
 * Recovery is deliberately separate and slower: `recoverService` only clears
 * the revoked flag after an explicit confirmation. Re-exposure then goes
 * through the normal plan/confirm/apply flow with observed evidence, so a
 * revoked service is never silently re-exposed.
 *
 * Scope: local proxy only. Revoking exposure on remote components
 * (provider adapters) is not part of this path.
 */

export type RevokeOutcomeStatus = "succeeded" | "failed" | "pending";

export interface RevokeOutcome {
  serviceId: string;
  name: string;
  routerName: string;
  /** Observed outcome, never assumed: succeeded only after the proxy API
   *  confirms the router is gone; pending when the proxy could not be
   *  observed at all. */
  status: RevokeOutcomeStatus;
  detail: string;
}

export interface RevokeOperationRecord {
  operation: Operation;
  outcomes: RevokeOutcome[];
  observedRouters: { name: string; enabled: boolean }[];
  health: { reachable: boolean; detail: string };
  /** True only when every outcome is "succeeded" (observed). */
  confirmed: boolean;
}

interface OperationRow {
  id: string;
  kind: string;
  status: string;
  plan_json: string | null;
  observed_json: string | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

function readOperation(db: Database.Database, id: string): Operation {
  const row = db.prepare("SELECT * FROM operations WHERE id = ?").get(id) as
    | OperationRow
    | undefined;
  if (!row) throw new Error(`operation ${id} vanished`);
  return {
    id: row.id,
    kind: row.kind as Operation["kind"],
    status: row.status as Operation["status"],
    planJson: row.plan_json,
    observedJson: row.observed_json,
    error: row.error,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  };
}

/**
 * Revoke one or more services immediately. Throws ValidationError when an id
 * is unknown, already deleted, or already revoked (revocation is not silently
 * repeated; recovery is the explicit opposite action).
 */
export async function emergencyRevoke(
  db: Database.Database,
  cfg: { proxyConfigDir: string },
  manager: TraefikManager,
  serviceIds: string[],
  observeTimeoutMs = 5000,
): Promise<RevokeOperationRecord> {
  if (!Array.isArray(serviceIds) || serviceIds.length === 0) {
    throw new ValidationError("At least one service id is required");
  }
  const targets = serviceIds.map((id) => {
    const svc = getService(db, id);
    if (!svc) throw new ValidationError(`Service ${id} not found`);
    if (svc.deleted) throw new ValidationError(`Service '${svc.spec.name}' is deleted`);
    if (svc.revoked) {
      throw new ValidationError(
        `Service '${svc.spec.name}' is already revoked; recovery is the explicit opposite action`,
      );
    }
    return svc;
  });

  const opId = crypto.randomUUID();
  const now = new Date().toISOString();
  const plan = {
    kind: "emergency-revoke",
    intent: "emergency",
    serviceIds,
    services: targets.map((s) => s.spec.name),
  };
  db.prepare(
    `INSERT INTO operations (id, kind, status, plan_json, observed_json, error, created_at, finished_at)
     VALUES (?, 'emergency-revoke', 'planned', ?, NULL, NULL, ?, NULL)`,
  ).run(opId, JSON.stringify(plan), now);

  // Mark the desired state revoked and bump the global revision so any later
  // plan/apply keeps the removal authoritative.
  const rev = nextRevision(db);
  for (const svc of targets) markRevoked(db, svc.id, rev);

  // Immediately re-render the live proxy configuration without the revoked
  // routers and write it atomically (temp file + rename), the same write
  // path the confirmed apply flow uses.
  const services = listServices(db, true);
  const yaml = renderDynamicConfigYaml(services);
  const target = path.join(cfg.proxyConfigDir, "traefik-dynamic.yaml");
  const tmp = target + ".tmp";
  fs.writeFileSync(tmp, yaml);
  fs.renameSync(tmp, target);

  // Observe the proxy; do not assume the write was enforced.
  const deadline = Date.now() + observeTimeoutMs;
  let observed: { name: string; enabled: boolean }[] = [];
  while (Date.now() < deadline) {
    observed = await manager.observeRouters();
    const stillPresent = targets.some((svc) =>
      observed.some((r) => r.name === `ochotona-${svc.spec.name}` && r.enabled),
    );
    if (!stillPresent) break;
    await new Promise((r) => setTimeout(r, 300));
  }

  const health = await manager.health();
  const outcomes: RevokeOutcome[] = targets.map((svc) => {
    const routerName = `ochotona-${svc.spec.name}`;
    const gone = !observed.some((r) => r.name === routerName && r.enabled);
    if (!health.reachable) {
      // Config is persisted, but enforcement could not be observed.
      return {
        serviceId: svc.id,
        name: svc.spec.name,
        routerName,
        status: "pending" as const,
        detail: `Proxy API unreachable (${health.detail}); routing removed from the persisted configuration, removal on the proxy not observed`,
      };
    }
    if (gone) {
      return {
        serviceId: svc.id,
        name: svc.spec.name,
        routerName,
        status: "succeeded" as const,
        detail: `Router '${routerName}' no longer observed as enabled on the proxy`,
      };
    }
    return {
      serviceId: svc.id,
      name: svc.spec.name,
      routerName,
      status: "failed" as const,
      detail: `Proxy API reachable but router '${routerName}' is still observed as enabled; removal not confirmed`,
    };
  });

  const confirmed = outcomes.every((o) => o.status === "succeeded");
  const error = confirmed
    ? null
    : outcomes
        .filter((o) => o.status !== "succeeded")
        .map((o) => `'${o.name}': ${o.detail}`)
        .join("; ");
  const finishedAt = new Date().toISOString();
  db.prepare(
    "UPDATE operations SET status = ?, observed_json = ?, error = ?, finished_at = ? WHERE id = ?",
  ).run(
    confirmed ? "applied" : "failed",
    JSON.stringify({ outcomes, observed, health }),
    error,
    finishedAt,
    opId,
  );

  return {
    operation: readOperation(db, opId),
    outcomes,
    observedRouters: observed,
    health: { reachable: health.reachable, detail: health.detail },
    confirmed,
  };
}

/**
 * Recovery: clear the revoked flag after an explicit confirmation. This does
 * NOT re-expose anything; the service returns to the desired state only
 * through the normal plan/confirm/apply flow, which re-adds the router after
 * observation. The recovery itself is recorded as an auditable operation.
 */
export function recoverService(
  db: Database.Database,
  id: string,
  confirm: boolean | undefined,
): { service: Service | null; operation: Operation } {
  if (!confirm) {
    throw new ValidationError(
      "Recovery requires explicit confirmation (confirm: true); a revoked service is never re-exposed silently",
    );
  }
  const svc = getService(db, id);
  if (!svc) throw new ValidationError(`Service ${id} not found`);
  if (!svc.revoked) {
    throw new ValidationError(`Service '${svc.spec.name}' is not revoked`);
  }
  const opId = crypto.randomUUID();
  const now = new Date().toISOString();
  const rev = nextRevision(db);
  clearRevoked(db, id, rev);
  const updated = getService(db, id)!;
  db.prepare(
    `INSERT INTO operations (id, kind, status, plan_json, observed_json, error, created_at, finished_at)
     VALUES (?, 'recovery', 'applied', ?, ?, NULL, ?, ?)`,
  ).run(
    opId,
    JSON.stringify({ kind: "recovery", serviceId: id, name: updated.spec.name }),
    JSON.stringify({
      revoked: false,
      reExposed: false,
      nextStep: "Re-exposure requires the plan/confirm/apply flow with observed evidence",
    }),
    now,
    now,
  );
  return { service: updated, operation: readOperation(db, opId) };
}

/** Auditable history of revocation and recovery operations. */
export function revokeHistory(db: Database.Database): {
  operations: (Omit<Operation, "planJson" | "observedJson"> & {
    plan: Record<string, unknown> | null;
    observed: Record<string, unknown> | null;
  })[];
} {
  const rows = db
    .prepare(
      "SELECT * FROM operations WHERE kind IN ('emergency-revoke', 'recovery') ORDER BY created_at DESC LIMIT 50",
    )
    .all() as OperationRow[];
  return {
    operations: rows.map((r) => ({
      id: r.id,
      kind: r.kind as Operation["kind"],
      status: r.status as Operation["status"],
      error: r.error,
      createdAt: r.created_at,
      finishedAt: r.finished_at,
      plan: r.plan_json ? (JSON.parse(r.plan_json) as Record<string, unknown>) : null,
      observed: r.observed_json
        ? (JSON.parse(r.observed_json) as Record<string, unknown>)
        : null,
    })),
  };
}