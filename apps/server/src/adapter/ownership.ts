/**
 * Ownership mapping and revision bookkeeping for remote projections (B2).
 *
 * Offline scaffold: the store is an interface plus an in-memory reference
 * implementation so the semantics can be tested without persistence or a
 * provider. Milestone 4 replaces the in-memory implementation with durable
 * storage (the local database) once a real adapter exists; the semantics
 * below are what the durable version must preserve.
 */

import crypto from "node:crypto";
import type {
  LocalResourceId,
  OperationOutcome,
  OwnershipRecord,
  OwnershipState,
  ProjectionRevision,
  RemoteOperationKind,
  RemoteOperationRecord,
  RemoteOperationStatus,
  RemoteResourceId,
} from "./types.js";

export interface OwnershipStore {
  get(localId: LocalResourceId): OwnershipRecord | undefined;
  list(): OwnershipRecord[];
  put(record: OwnershipRecord): void;
  remove(localId: LocalResourceId): void;
  recordOperation(record: RemoteOperationRecord): void;
  listOperations(): RemoteOperationRecord[];
}

/**
 * Reference implementation for offline tests. Deliberately in-memory only:
 * it must not be mistaken for durable bookkeeping. A restart loses state,
 * which is exactly why the durable implementation is a milestone-4 item.
 */
export class InMemoryOwnershipStore implements OwnershipStore {
  private readonly records = new Map<LocalResourceId, OwnershipRecord>();
  private readonly operations: RemoteOperationRecord[] = [];

  get(localId: LocalResourceId): OwnershipRecord | undefined {
    return this.records.get(localId);
  }

  list(): OwnershipRecord[] {
    return [...this.records.values()];
  }

  put(record: OwnershipRecord): void {
    this.records.set(record.localId, record);
  }

  remove(localId: LocalResourceId): void {
    this.records.delete(localId);
  }

  recordOperation(record: RemoteOperationRecord): void {
    this.operations.push(record);
  }

  listOperations(): RemoteOperationRecord[] {
    return [...this.operations];
  }
}

/** Outcome of folding one apply/reconcile result into the ownership map. */
export type OwnershipUpdate =
  | { kind: "updated"; record: OwnershipRecord }
  /** Rejected: a newer revision already holds this mapping. */
  | { kind: "stale-rejected"; localId: LocalResourceId; currentRevision: ProjectionRevision }
  | { kind: "unchanged"; localId: LocalResourceId };

/**
 * Fold an applied outcome into the ownership mapping, enforcing the
 * stale-revision rule: a revision older than the acknowledged revision never
 * overwrites a newer one, regardless of the stored state — a newer mapping
 * always wins, so e.g. a deletion-pending record at revision 3 can never be
 * downgraded by a stale active write at revision 2. Used for both
 * creates/updates and acknowledgements.
 */
export function applyOwnershipUpdate(
  store: OwnershipStore,
  input: {
    localId: LocalResourceId;
    providerId: string;
    remoteId: RemoteResourceId;
    revision: ProjectionRevision;
    state: OwnershipState;
    now?: string;
  },
): OwnershipUpdate {
  const existing = store.get(input.localId);
  const now = input.now ?? new Date().toISOString();
  if (existing && input.revision < existing.projectionRevision) {
    return {
      kind: "stale-rejected",
      localId: input.localId,
      currentRevision: existing.projectionRevision,
    };
  }
  const record: OwnershipRecord = {
    localId: input.localId,
    providerId: input.providerId,
    remoteId: input.remoteId,
    projectionRevision: Math.max(existing?.projectionRevision ?? 0, input.revision),
    state: input.state,
    updatedAt: now,
  };
  store.put(record);
  return { kind: "updated", record };
}

/**
 * Validate an acknowledgement before recording it as applied: provider
 * identity, resource identity, and revision must all match the local
 * mapping (docs/synchronization.md). Anything else is drift to report, not
 * an acknowledgement.
 */
export function validateAcknowledgement(
  record: OwnershipRecord,
  ack: { providerId: string; remoteId: RemoteResourceId; revision: ProjectionRevision },
): { ok: true } | { ok: false; reason: string } {
  if (ack.providerId !== record.providerId) {
    return { ok: false, reason: `acknowledgement from '${ack.providerId}' for a '${record.providerId}' mapping` };
  }
  if (ack.remoteId !== record.remoteId) {
    return { ok: false, reason: `acknowledgement for '${ack.remoteId}' does not match owned resource '${record.remoteId}'` };
  }
  if (ack.revision < record.projectionRevision) {
    return { ok: false, reason: `stale acknowledgement at revision ${ack.revision} (owned at ${record.projectionRevision})` };
  }
  return { ok: true };
}

/** Derive the operation status from per-resource outcomes. */
export function summarizeStatus(outcomes: OperationOutcome[]): RemoteOperationStatus {
  if (outcomes.length === 0) return "completed";
  const applied = outcomes.filter((o) => o.status === "applied").length;
  if (applied === outcomes.length) return "completed";
  if (applied === 0) {
    // A real failure outweighs deliberate skips or deferrals: report it.
    if (outcomes.some((o) => o.status === "failed")) return "failed";
    return "pending";
  }
  return "partial";
}

/**
 * Build a durable operation record from outcomes. Partial failures keep the
 * full per-resource result list; nothing is collapsed into a single success.
 */
export function buildOperationRecord(input: {
  kind: RemoteOperationKind;
  planJson: string;
  outcomes: OperationOutcome[];
  error?: string | null;
  now?: string;
}): RemoteOperationRecord {
  const now = input.now ?? new Date().toISOString();
  const status = summarizeStatus(input.outcomes);
  return {
    id: crypto.randomUUID(),
    kind: input.kind,
    status,
    planJson: input.planJson,
    outcomesJson: JSON.stringify(input.outcomes),
    error: input.error ?? null,
    createdAt: now,
    finishedAt: now,
  };
}
