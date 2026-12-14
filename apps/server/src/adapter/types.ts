/**
 * Remote-access adapter contract — offline foundation for PLAN.md milestone 4.
 *
 * This module defines the typed boundary between the local controller and an
 * optional remote-access provider. It is deliberately provider-agnostic and
 * has NO live provider implementation: no Pangolin/NetBird calls, no
 * credentials, no network. See docs/adapter-foundation.md for what is
 * scaffolded versus what milestone 4 still requires.
 *
 * Design constraints taken from docs/synchronization.md:
 * - The local controller is the sole desired-state authority. Remote systems
 *   hold and acknowledge versioned projections only.
 * - There is no bidirectional sync between independently writable databases:
 *   nothing in this contract accepts provider-originated writes as authority.
 * - A transport receipt is not proof of enforcement: operations report
 *   per-resource outcomes and observed revisions, and only observed state may
 *   mark a projection applied.
 * - Deleted local resources are removed from the provider through durable
 *   deletion bookkeeping, never by inferring ownership of unrelated objects.
 */

export type ProviderId = string;
export type LocalResourceId = string;
export type RemoteResourceId = string;

/**
 * Monotonic, provider-scoped revision of the desired-state projection.
 * Revisions are assigned by the local controller; the provider may echo an
 * observed revision but may not assign one.
 */
export type ProjectionRevision = number;

/**
 * Sanitized desired-state slice a provider must hold for one local resource.
 * Intentionally opaque and generic: concrete projection shapes are chosen per
 * provider once its verified API contract exists (milestone 4), so this type
 * must not grow provider-specific fields speculatively.
 */
export interface ProjectionSpec {
  /** Stable projection kind, e.g. "reverse-proxy-site". */
  kind: string;
  /** Projection payload; validated per provider adapter, not here. */
  payload: Record<string, unknown>;
  /**
   * True when applying this projection grants or widens network reachability.
   * Access-expanding changes require explicit confirmation and are never
   * replayed automatically after an outage or reconnection.
   */
  accessExpanding: boolean;
}

/** A versioned desired-state projection for one local resource. */
export interface ResourceProjection {
  localId: LocalResourceId;
  providerId: ProviderId;
  revision: ProjectionRevision;
  spec: ProjectionSpec;
}

/**
 * Local ownership mapping: which remote resource Ochotona owns for a local
 * resource, at which projection revision. Reconciliation may change or delete
 * mapped resources only; ownership of unrelated provider objects is never
 * inferred. Stored locally (see ownership.ts); the provider never owns this
 * mapping.
 *
 * A non-`active` record is not authoritative for creates/updates: reconcile
 * retries the pending removal and may reuse `remoteId` only for that removal.
 */
export interface OwnershipRecord {
  localId: LocalResourceId;
  providerId: ProviderId;
  remoteId: RemoteResourceId;
  /** Revision of the projection the provider last acknowledged. */
  projectionRevision: ProjectionRevision;
  /**
   * Non-`active` states are not authoritative: no create/update may reuse the
   * mapping until the pending removal is observed or a fresh explicit
   * confirmation re-establishes it (revoked->active).
   */
  state: OwnershipState;
  updatedAt: string;
}

export type OwnershipState =
  /** Mapping established and projection acknowledged at projectionRevision. */
  | "active"
  /**
   * Locally revoked; the remote resource must be removed, not reused. A
   * revoked mapping stays authoritative until a fresh explicit confirmation
   * re-establishes it — a desired projection alone never revives it, and a
   * reconcile retries the failed removal.
   */
  | "revoked"
  /**
   * A deletion was attempted but could not be confirmed (e.g. provider
   * unreachable). Durable deletion bookkeeping: reconcile retries it and only
   * clears it on observed removal.
   */
  | "deletion-pending";

/**
 * Capability discovery result. `edition` and `apiProvenance` are null until
 * a real provider contract has been verified against a pinned version;
 * milestone 4 must record them from the provider owner's documentation or
 * repository, never from a moving public document.
 */
export interface CapabilityDiscovery {
  providerId: ProviderId;
  /** Version the capabilities were verified against (pinned, not "latest"). */
  providerVersion: string;
  /** Provider edition/license tier; null = not yet established. */
  edition: string | null;
  /** Provenance of the API contract; null = not yet established. */
  apiProvenance: {
    /** Human-readable identifier of the verified source (repo/doc/version). */
    source: string;
    /** When the contract was verified. */
    verifiedAt: string;
  } | null;
  capabilities: AdapterCapabilities;
}

export interface AdapterCapabilities {
  /** Provider can list the resources Ochotona owns (needed for drift/deletion). */
  observedStateReadback: boolean;
  /** Reconciliation can compare a full desired-state snapshot. */
  snapshotReconcile: boolean;
  /** Provider offers idempotency keys to make repeated applies safe. */
  idempotencyKeys: boolean;
  /** Owned resources can be deleted programmatically. */
  deletion: boolean;
}

export type ProjectionChangeKind = "create" | "update" | "delete";

/** One planned change against the provider, derived from a snapshot diff. */
export interface ProjectionChange {
  kind: ProjectionChangeKind;
  localId: LocalResourceId;
  /** Remote resource affected; null for creates. */
  remoteId: RemoteResourceId | null;
  /** Projection to apply; null for deletes. */
  projection: ResourceProjection | null;
  accessExpanding: boolean;
}

/** Result of comparing local desired state with owned remote state. */
export interface RemotePlan {
  providerId: ProviderId;
  /** Local desired revision the plan was computed from. */
  desiredRevision: ProjectionRevision;
  changes: ProjectionChange[];
  /** Refusals (unsupported protections), never silently dropped. */
  refusals: string[];
  /** True when any change is access-expanding and needs confirmation. */
  requiresConfirmation: boolean;
}

/**
 * Single-use confirmation token, bound to one exact plan. Mirrors the local
 * confirm-token pattern: spent on apply even when the apply partially fails,
 * reconnection never reuses an old token, and connectivity returning does not
 * itself approve pending access-expanding changes.
 */
export interface ConfirmToken {
  token: string;
  /** Canonical JSON of the confirmed plan payload. */
  planJson: string;
  createdAt: string;
  expiresAt: string;
  used: boolean;
}

export type OutcomeStatus =
  /** Provider applied the projection and reported the observed revision. */
  | "applied"
  /** The attempt failed; the local operation record keeps the reason. */
  | "failed"
  /** Not attempted (e.g. provider unreachable); stays pending, retriable. */
  | "pending"
  /** Rejected because a newer revision exists; an old revision never wins. */
  | "stale"
  /** Deliberately not applied (e.g. unconfirmed access-expanding change). */
  | "skipped";

/**
 * Per-resource outcome of one remote operation. Partial failures are
 * recorded here rather than collapsed into a single boolean: which
 * projections/revocations succeeded and which did not must stay visible.
 */
export interface OperationOutcome {
  localId: LocalResourceId;
  remoteId: RemoteResourceId | null;
  kind: ProjectionChangeKind;
  revision: ProjectionRevision;
  status: OutcomeStatus;
  /** Revision the provider observed after applying, when it reports one. */
  observedRevision?: ProjectionRevision;
  error?: string;
}

export type RemoteOperationKind = "apply" | "reconcile" | "revoke";
export type RemoteOperationStatus =
  | "completed" // every outcome applied
  | "partial" // some applied, some failed/pending — recorded, not hidden
  | "failed" // nothing applied
  | "pending"; // nothing attempted; provider unreachable or unconfirmed

/**
 * Durable record of one remote operation, consistent with the local
 * operations-table pattern (planned payload, observed results, error,
 * timestamps). `outcomesJson` holds the serialized OperationOutcome[].
 */
export interface RemoteOperationRecord {
  id: string;
  kind: RemoteOperationKind;
  status: RemoteOperationStatus;
  planJson: string;
  outcomesJson: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

/** What the provider actually holds, read back through its own API. */
export interface ObservedRemoteState {
  reachable: boolean;
  detail: string;
  /** Only resources within the ownership mapping are listed. */
  owned: {
    remoteId: RemoteResourceId;
    revision: ProjectionRevision;
    spec: ProjectionSpec;
  }[];
  checkedAt: string;
}

/**
 * The typed contract every remote-access adapter implements.
 *
 * Operations: plan → confirm → apply, plus observe (readback), reconcile
 * (full snapshot comparison including deletions), and revoke (explicit local
 * lockdown of owned remote resources). Implementations must be safe to retry:
 * repeated reconciliation must not duplicate resources or repeat ambiguous
 * side effects.
 */
export interface RemoteAccessAdapter {
  readonly providerId: ProviderId;

  /** What this provider version can actually do, with recorded provenance. */
  discoverCapabilities(): Promise<CapabilityDiscovery>;

  /**
   * Diff local desired state against the ownership mapping and the observed
   * remote state into a plan. `ownership` is the local mapping; the provider
   * never supplies it. Non-active mappings (revoked, deletion-pending) are
   * excluded from the create/update path: the plan retries their pending
   * removal instead, and revoked->active requires a fresh explicit
   * confirmation (never a plain revision bump).
   */
  plan(
    desired: ResourceProjection[],
    ownership: OwnershipRecord[],
    observed: ObservedRemoteState,
  ): Promise<RemotePlan>;

  /** Issue a single-use confirmation token bound to the exact plan payload. */
  confirm(planJson: string): Promise<ConfirmToken>;

  /**
   * Apply a confirmed plan. Returns per-resource outcomes; a partial failure
   * is reported as such and never as success. A plan containing
   * access-expanding changes requires a valid confirmation token; without one
   * it is refused outright (no silent public exposure).
   */
  apply(
    planJson: string,
    token: string | null,
  ): Promise<{ outcomes: OperationOutcome[]; status: RemoteOperationStatus }>;

  /** Read back what the provider holds for owned resources. */
  observe(): Promise<ObservedRemoteState>;

  /**
   * Full desired-state reconciliation: create missing projections, update
   * changed ones, delete owned resources no longer desired (including
   * previously failed removals and revoked mappings whose remote resource
   * still exists). `ownership` is the local mapping; the provider never
   * supplies it. Access-expanding changes are applied only when `confirmToken`
   * covers the derived plan; otherwise they are reported as skipped, never
   * applied silently. A revoked mapping is never revived by reconciliation;
   * re-establishing it requires a fresh explicit confirmation.
   */
  reconcile(
    desired: ResourceProjection[],
    ownership: OwnershipRecord[],
    confirmToken: string | null,
  ): Promise<{
    outcomes: OperationOutcome[];
    status: RemoteOperationStatus;
  }>;

  /**
   * Explicit revocation of owned remote resources (local lockdown). Must not
   * require remote cooperation for the local side to succeed, and must report
   * which revocations could not reach the provider.
   */
  revoke(localIds: LocalResourceId[]): Promise<{ outcomes: OperationOutcome[] }>;
}
