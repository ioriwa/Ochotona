/**
 * Projection reconciliation engine — wires a RemoteAccessAdapter to the local
 * ownership mapping. Provider-agnostic: works with any adapter implementation,
 * including the synthetic fixture used by the offline failure matrix.
 *
 * Rules enforced here (docs/synchronization.md):
 * - The local desired state is the only authority; the ownership mapping is
 *   updated only from observed per-resource outcomes, never from a transport
 *   receipt.
 * - Stale revisions never overwrite newer acknowledged revisions.
 * - Partial failures are recorded per resource; one failing resource does not
 *   block unrelated ones.
 * - Failed deletions become durable `deletion-pending` bookkeeping and are
 *   retried by the next reconcile; the mapping is only cleared on an observed
 *   removal.
 * - A revoked mapping is authoritative: reconcile retries the failed remote
 *   removal and never revives it. revoked->active happens only when the
 *   removal was observed and a fresh explicit confirmation re-establishes the
 *   resource — never from a plain revision bump or an old approved operation.
 * - Reconciliation replays approved desired state only; it never re-issues
 *   confirmation tokens. Access-expanding changes are applied only with a
 *   confirmation covering them, so reconnection cannot silently publish.
 */

import type { OwnershipStore } from "./ownership.js";
import {
  applyOwnershipUpdate,
  buildOperationRecord,
} from "./ownership.js";
import type {
  LocalResourceId,
  ObservedRemoteState,
  OperationOutcome,
  RemoteAccessAdapter,
  RemoteOperationRecord,
  RemotePlan,
  ResourceProjection,
} from "./types.js";

export interface ReconcileResult {
  plan: RemotePlan;
  outcomes: OperationOutcome[];
  status: RemoteOperationRecord["status"];
  record: RemoteOperationRecord;
}

/** Plan against observed state and the local ownership mapping. */
export async function planProjection(
  adapter: RemoteAccessAdapter,
  store: OwnershipStore,
  desired: ResourceProjection[],
): Promise<{ plan: RemotePlan; observed: ObservedRemoteState }> {
  const observed = await adapter.observe();
  const plan = await adapter.plan(desired, store.list(), observed);
  return { plan, observed };
}

/**
 * Apply an explicitly confirmed plan through the adapter and fold the
 * observed outcomes into the ownership mapping. The adapter enforces token
 * validity; this function only records what happened per resource.
 */
export async function applyConfirmedProjection(
  adapter: RemoteAccessAdapter,
  store: OwnershipStore,
  planJson: string,
  token: string,
): Promise<ReconcileResult> {
  const plan = JSON.parse(planJson) as RemotePlan;
  const { outcomes } = await adapter.apply(planJson, token);
  const record = buildOperationRecord({ kind: "apply", planJson, outcomes });
  store.recordOperation(record);
  foldOutcomes(store, adapter.providerId, outcomes);
  return { plan, outcomes, status: record.status, record };
}

/**
 * Full desired-state reconciliation with durable deletion bookkeeping. Safe
 * to call repeatedly, including right after a reconnection: applied results
 * update revisions, failed deletions stay `deletion-pending`, revoked
 * mappings get their failed removal retried, and pending outcomes are simply
 * retried — no duplicate resources are created because changes are derived
 * from the ownership mapping and observed state, not from an event queue.
 * `confirmToken` (optional) must cover the derived plan for access-expanding
 * changes to be applied; otherwise they are skipped.
 */
export async function reconcileProjection(
  adapter: RemoteAccessAdapter,
  store: OwnershipStore,
  desired: ResourceProjection[],
  confirmToken: string | null = null,
): Promise<ReconcileResult> {
  const { plan, observed } = await planProjection(adapter, store, desired);
  const { outcomes } = await adapter.reconcile(desired, store.list(), confirmToken);
  const planJson = JSON.stringify(plan);
  const record = buildOperationRecord({ kind: "reconcile", planJson, outcomes });
  store.recordOperation(record);
  foldOutcomes(store, adapter.providerId, outcomes);
  return { plan, outcomes, status: record.status, record };
}

/**
 * Explicit revocation (local lockdown). The local revocation is recorded
 * first so it survives even when the provider is unreachable; remote
 * revocations that could not be confirmed stay visible as failed outcomes and
 * keep `deletion-pending` bookkeeping for a later retry.
 */
export async function revokeProjection(
  adapter: RemoteAccessAdapter,
  store: OwnershipStore,
  localIds: LocalResourceId[],
): Promise<{ outcomes: OperationOutcome[]; record: RemoteOperationRecord }> {
  const now = new Date().toISOString();
  for (const localId of localIds) {
    const existing = store.get(localId);
    if (existing) {
      store.put({ ...existing, state: "revoked", updatedAt: now });
    }
  }
  const { outcomes } = await adapter.revoke(localIds);
  foldOutcomes(store, adapter.providerId, outcomes);
  const planJson = JSON.stringify({ kind: "revoke", localIds });
  const record = buildOperationRecord({ kind: "revoke", planJson, outcomes });
  store.recordOperation(record);
  return { outcomes, record };
}

/**
 * Fold observed outcomes into the ownership mapping:
 * - applied create/update → mapping advanced to the observed revision, but
 *   only when the existing mapping is `active` or absent; a stale/foreign
 *   result for a revoked or deletion-pending mapping never springs it back
 *   to active (revoked->active needs a fresh explicit confirmation);
 * - stale → ignored (the newer revision keeps ownership);
 * - applied delete → mapping removed (observed removal);
 * - failed/pending delete → mapping kept as `deletion-pending` so the next
 *   reconcile retries the removal; an explicit revocation stays `revoked`.
 */
function foldOutcomes(
  store: OwnershipStore,
  providerId: string,
  outcomes: OperationOutcome[],
): void {
  const now = new Date().toISOString();
  for (const o of outcomes) {
    if (o.kind === "delete") {
      if (o.status === "applied") {
        store.remove(o.localId);
      } else if (o.remoteId && o.status !== "skipped") {
        const existing = store.get(o.localId);
        store.put({
          localId: o.localId,
          providerId,
          remoteId: o.remoteId,
          projectionRevision: existing?.projectionRevision ?? 0,
          // An explicit local revocation stays authoritative; a failed remote
          // removal is visible in the operation record, not by downgrading the
          // revocation.
          state: existing?.state === "revoked" ? "revoked" : "deletion-pending",
          updatedAt: now,
        });
      }
      continue;
    }
    if (o.status !== "applied" || !o.remoteId) continue;
    const existing = store.get(o.localId);
    if (existing && existing.state !== "active") {
      // A revoked or deletion-pending mapping is not authoritative: an
      // applied result must not reactivate it or reuse its remoteId. The
      // pending removal stays queued for the next reconcile; reviving the
      // resource requires a fresh explicit confirmation.
      continue;
    }
    applyOwnershipUpdate(store, {
      localId: o.localId,
      providerId,
      remoteId: o.remoteId,
      revision: o.observedRevision ?? o.revision,
      state: "active",
      now,
    });
  }
}
