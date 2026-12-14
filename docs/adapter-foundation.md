# Remote-access adapter foundation (milestone 4 scaffold)

Status: **offline scaffold only.** This document describes what exists in
`apps/server/src/adapter/` and what PLAN.md milestone 4 still requires. No
remote-access provider is integrated: there are no Pangolin or NetBird API
calls, no credentials, no provider catalog, no publishing, and nothing is
deployed. All tests run against a synthetic fixture provider and make no
network connections.

## What is scaffolded

### Adapter contract (`adapter/types.ts`)

A provider-agnostic typed boundary between the local controller and an
optional remote provider, designed against [synchronization.md](synchronization.md):

- The local controller is the sole desired-state authority. Providers hold
  **versioned projections** (`ResourceProjection`, monotonic
  `ProjectionRevision`) and acknowledge them; there is no bidirectional sync
  between independently writable databases.
- Operations: `plan` → `confirm` (single-use token bound to one exact plan) →
  `apply`, plus `observe` (readback), `reconcile` (full snapshot comparison),
  and `revoke` (explicit lockdown).
- Capability discovery (`CapabilityDiscovery`) reports what a provider
  version can actually do. `edition` and `apiProvenance` are typed but
  **null by design** until a real contract has been verified against a pinned
  provider version.
- Per-resource outcomes (`OperationOutcome`) distinguish `applied`, `failed`,
  `pending`, `stale`, and `skipped`; a transport receipt is never treated as
  proof of enforcement.

### Ownership mapping and revision bookkeeping (`adapter/ownership.ts`)

- `OwnershipRecord` maps each local resource to the provider resource Ochotona
  owns, at an acknowledged revision, with states `active`, `revoked`, and
  `deletion-pending`. Reconciliation touches mapped resources only.
- Stale-revision rejection: an older revision never overwrites a newer
  acknowledged one (`applyOwnershipUpdate`, plus provider-boundary stale
  outcomes), and acknowledgements are validated for provider identity,
  resource identity, and revision (`validateAcknowledgement`).
- Partial failures are recorded per resource in durable-shaped operation
  records (`RemoteOperationRecord`, mirroring the local operations table),
  never collapsed into a single success.
- Storage is an interface with an **in-memory reference implementation only**;
  durable persistence is a milestone-4 item.

### Reconciliation engine (`adapter/projection.ts`)

Provider-agnostic orchestration: plans are derived from the ownership mapping
and observed state (not an event queue), so repeated reconciliation does not
duplicate resources. Failed deletions become durable `deletion-pending`
bookkeeping and are retried on the next reconcile; mappings are cleared only
on observed removal. Access-expanding changes are applied only with a
confirmation covering them — reconnection reconciles approved changes and
never silently publishes.

### Offline failure-test matrix (`adapter/adapter.test.ts`)

Tests derived from the required failure scenarios in
[synchronization.md](synchronization.md), all against
`SyntheticFixtureProvider` — an obviously synthetic double (fixed provider id
`synthetic-fixture`, synthetic resource ids, no domains, no accounts) with
explicit fault-injection knobs (outage, per-resource mutation/delete failure):

- deletion handling, including deletion during an outage with durable
  retry-after-reconnect bookkeeping;
- stale-revision rejection at both the ownership and provider boundary,
  independent of the stored ownership state;
- partial failure with per-resource recording that does not block unrelated
  resources;
- outage showing `pending` state while local desired state remains intact;
- reconnection reconciling approved changes without duplicates and without
  silent public exposure of unconfirmed access-expanding changes;
- local lockdown (revoke) staying authoritative across an outage and
  reconnection;
- revoked-mapping authority: a failed remote removal is retried by reconcile
  (never silently ignored), a plain revision bump cannot revive a revoked
  mapping, and re-establishing access-expanding revivals requires a fresh
  explicit confirmation;
- confirm-token validity: invalid, non-covering, and spent tokens refused.

These tests qualify the **contract and local bookkeeping semantics**. They
are not evidence about any real provider's behavior.

## What milestone 4 still requires

1. **Real provider API evaluation and qualification.** Choose and evaluate
   the actual integration API (e.g. Pangolin's official API) against a pinned
   provider version; record edition, authentication/permission model, API
   specification provenance, and tested operations. A moving public document
   is not a compatibility guarantee. **Needed from the repository owner:
   which provider edition and which API surface/version to target, and the
   authoritative provenance for its contract.**
2. **Durable persistence.** Replace the in-memory ownership store with
   database-backed ownership, projection, and remote-operation records,
   including crash/restart behavior and backup/restore semantics (an old
   backup must not be replayed as current intent).
3. **Guided connection flow.** First-time provider bootstrap without a
   circular dependency on the tunnel, explicit VPS/domain/account prerequisites,
   and clear separation between local access and remote authentication.
4. **Live qualification.** Real failure-injection and packet-path tests
   against the provider (the offline matrix above is necessary but not
   sufficient), plus verified behavior for lockdown, restore, and edge
   replacement scenarios.
5. **Concrete projection specs.** Per-provider projection shapes and
   idempotency strategy chosen from the verified API, not assumed.

## Explicit non-goals of this scaffold

- NOT wired to any provider; no provider SDK, endpoint, or credential exists
  in this codebase.
- No production catalog, publishing, or deployment path.
- No claim that any remote synchronization works; nothing here is exposed
  through the HTTP API or UI.
