/**
 * Offline failure-test matrix for the remote-access adapter foundation,
 * derived from the required failure scenarios in docs/synchronization.md.
 *
 * Everything here runs against the SyntheticFixtureProvider: no network, no
 * credentials, no real provider. These tests qualify the CONTRACT and the
 * local bookkeeping semantics only — they are not evidence that any real
 * provider behaves this way, and they are not the live qualification required
 * by PLAN.md milestone 4.
 */

import { describe, expect, it, beforeEach } from "vitest";
import {
  SyntheticFixtureProvider,
  fixtureProjection,
} from "./fixture-provider.js";
import {
  InMemoryOwnershipStore,
  applyOwnershipUpdate,
  summarizeStatus,
  validateAcknowledgement,
} from "./ownership.js";
import {
  applyConfirmedProjection,
  planProjection,
  reconcileProjection,
  revokeProjection,
} from "./projection.js";
import type { ResourceProjection } from "./types.js";

let provider: SyntheticFixtureProvider;
let store: InMemoryOwnershipStore;

beforeEach(() => {
  provider = new SyntheticFixtureProvider();
  store = new InMemoryOwnershipStore();
});

/** Apply a plan through confirm+apply and fold outcomes, as the UI flow does. */
async function confirmAndApply(desired: ResourceProjection[]) {
  const { plan } = await planProjection(provider, store, desired);
  const planJson = JSON.stringify(plan);
  const token = await provider.confirm(planJson);
  return applyConfirmedProjection(provider, store, planJson, token.token);
}

describe("capability discovery", () => {
  it("reports fixture capabilities without fabricated edition or provenance", async () => {
    const caps = await provider.discoverCapabilities();
    expect(caps.providerId).toBe("synthetic-fixture");
    expect(caps.edition).toBeNull();
    expect(caps.apiProvenance).toBeNull();
    expect(caps.capabilities.observedStateReadback).toBe(true);
    expect(caps.capabilities.snapshotReconcile).toBe(true);
  });
});

describe("ownership mapping and revisions", () => {
  it("advances the mapping only to observed revisions", async () => {
    await confirmAndApply([fixtureProjection("svc-a", 1)]);
    const record = store.get("svc-a");
    expect(record?.state).toBe("active");
    expect(record?.projectionRevision).toBe(1);
    expect(record?.remoteId).toBeTruthy();
  });

  it("rejects a stale revision instead of overwriting a newer one", () => {
    applyOwnershipUpdate(store, {
      localId: "svc-a",
      providerId: "synthetic-fixture",
      remoteId: "fx-1",
      revision: 5,
      state: "active",
    });
    const stale = applyOwnershipUpdate(store, {
      localId: "svc-a",
      providerId: "synthetic-fixture",
      remoteId: "fx-1",
      revision: 3,
      state: "active",
    });
    expect(stale.kind).toBe("stale-rejected");
    expect(store.get("svc-a")?.projectionRevision).toBe(5);
  });

  it("rejects stale revisions regardless of the stored state", () => {
    // A newer deletion-pending record at revision 5 must not be downgraded
    // by an outdated active write at revision 3 (status-independent guard).
    applyOwnershipUpdate(store, {
      localId: "svc-a",
      providerId: "synthetic-fixture",
      remoteId: "fx-1",
      revision: 5,
      state: "deletion-pending",
    });
    const stale = applyOwnershipUpdate(store, {
      localId: "svc-a",
      providerId: "synthetic-fixture",
      remoteId: "fx-1",
      revision: 3,
      state: "active",
    });
    expect(stale.kind).toBe("stale-rejected");
    const record = store.get("svc-a")!;
    expect(record.projectionRevision).toBe(5);
    expect(record.state).toBe("deletion-pending");
    // A revoked record is protected the same way.
    applyOwnershipUpdate(store, {
      localId: "svc-b",
      providerId: "synthetic-fixture",
      remoteId: "fx-2",
      revision: 4,
      state: "revoked",
    });
    expect(
      applyOwnershipUpdate(store, {
        localId: "svc-b",
        providerId: "synthetic-fixture",
        remoteId: "fx-2",
        revision: 2,
        state: "active",
      }).kind,
    ).toBe("stale-rejected");
    expect(store.get("svc-b")?.state).toBe("revoked");
  });

  it("refuses acknowledgements with wrong identity or stale revision", () => {
    applyOwnershipUpdate(store, {
      localId: "svc-a",
      providerId: "synthetic-fixture",
      remoteId: "fx-1",
      revision: 4,
      state: "active",
    });
    const record = store.get("svc-a")!;
    expect(
      validateAcknowledgement(record, {
        providerId: "some-other-provider",
        remoteId: "fx-1",
        revision: 4,
      }).ok,
    ).toBe(false);
    expect(
      validateAcknowledgement(record, {
        providerId: "synthetic-fixture",
        remoteId: "fx-999",
        revision: 4,
      }).ok,
    ).toBe(false);
    expect(
      validateAcknowledgement(record, {
        providerId: "synthetic-fixture",
        remoteId: "fx-1",
        revision: 2,
      }).ok,
    ).toBe(false);
    expect(
      validateAcknowledgement(record, {
        providerId: "synthetic-fixture",
        remoteId: "fx-1",
        revision: 5,
      }).ok,
    ).toBe(true);
  });

  it("rejects an out-of-order writer at the provider boundary (stale outcome)", async () => {
    // Establish revision 5, then a lagging writer submits revision 3.
    await reconcileProjection(provider, store, [fixtureProjection("svc-a", 5)]);
    const stalePlan = {
      providerId: provider.providerId,
      desiredRevision: 3,
      changes: [
        {
          kind: "update" as const,
          localId: "svc-a",
          remoteId: store.get("svc-a")!.remoteId,
          projection: fixtureProjection("svc-a", 3),
          accessExpanding: false,
        },
      ],
      refusals: [],
      requiresConfirmation: false,
    };
    const planJson = JSON.stringify(stalePlan);
    const token = await provider.confirm(planJson);
    const result = await provider.apply(planJson, token.token);
    expect(result.outcomes[0].status).toBe("stale");
    expect(store.get("svc-a")?.projectionRevision).toBe(5);
  });
});

describe("deletion handling", () => {
  it("removes owned resources on reconcile after local deletion", async () => {
    await confirmAndApply([fixtureProjection("svc-a", 1), fixtureProjection("svc-b", 1)]);
    const removedId = store.get("svc-b")!.remoteId;
    // svc-b deleted locally: reconcile against the remaining desired state.
    const result = await reconcileProjection(provider, store, [
      fixtureProjection("svc-a", 1),
    ]);
    expect(result.outcomes.find((o) => o.localId === "svc-b")?.status).toBe("applied");
    expect(store.get("svc-b")).toBeUndefined();
    const observed = await provider.observe();
    expect(observed.owned.map((o) => o.remoteId)).not.toContain(removedId);
  });

  it("keeps durable deletion bookkeeping through an outage and retries on reconnect", async () => {
    await confirmAndApply([fixtureProjection("svc-a", 1)]);
    // Local deletion while the provider is unreachable.
    provider.faults.outage = true;
    const duringOutage = await reconcileProjection(provider, store, []);
    const deleteOutcome = duringOutage.outcomes.find((o) => o.kind === "delete");
    expect(deleteOutcome?.status).toBe("pending");
    expect(store.get("svc-a")?.state).toBe("deletion-pending");
    // Reconnect: the same desired state retries the removal, exactly once.
    provider.faults.outage = false;
    const afterReconnect = await reconcileProjection(provider, store, []);
    expect(afterReconnect.outcomes.find((o) => o.kind === "delete")?.status).toBe(
      "applied",
    );
    expect(store.get("svc-a")).toBeUndefined();
    const observed = await provider.observe();
    expect(observed.owned).toHaveLength(0);
  });

  it("marks a refused deletion deletion-pending and retries it later", async () => {
    await confirmAndApply([fixtureProjection("svc-a", 1)]);
    provider.faults.failDeletesFor.add("svc-a");
    const failed = await reconcileProjection(provider, store, []);
    expect(failed.outcomes.find((o) => o.kind === "delete")?.status).toBe("failed");
    expect(store.get("svc-a")?.state).toBe("deletion-pending");
    provider.faults.failDeletesFor.clear();
    const retried = await reconcileProjection(provider, store, []);
    expect(retried.outcomes.find((o) => o.kind === "delete")?.status).toBe("applied");
    expect(store.get("svc-a")).toBeUndefined();
  });
});

describe("partial failure", () => {
  it("records per-resource results without blocking unrelated resources", async () => {
    provider.faults.failMutationsFor.add("svc-b");
    const result = await confirmAndApply([
      fixtureProjection("svc-a", 1),
      fixtureProjection("svc-b", 1),
    ]);
    expect(result.status).toBe("partial");
    const byId = new Map(result.outcomes.map((o) => [o.localId, o]));
    expect(byId.get("svc-a")?.status).toBe("applied");
    expect(byId.get("svc-b")?.status).toBe("failed");
    expect(byId.get("svc-b")?.error).toBeTruthy();
    // The failing resource has no mapping; the healthy one does.
    expect(store.get("svc-a")?.state).toBe("active");
    expect(store.get("svc-b")).toBeUndefined();
    // The operation record keeps both outcomes visible.
    const record = store.listOperations().at(-1)!;
    const outcomes = JSON.parse(record.outcomesJson!);
    expect(outcomes).toHaveLength(2);
    expect(record.status).toBe("partial");
  });
});

describe("outage behavior", () => {
  it("shows pending state during an outage and keeps local desired state intact", async () => {
    provider.faults.outage = true;
    const observed = await provider.observe();
    expect(observed.reachable).toBe(false);
    const result = await reconcileProjection(provider, store, [
      fixtureProjection("svc-a", 1),
    ]);
    expect(result.status).toBe("pending");
    expect(result.outcomes[0].status).toBe("pending");
    expect(store.listOperations().at(-1)?.status).toBe("pending");
    // Local desired state survives; nothing is falsely reported as applied.
    expect(store.listOperations().at(-1)?.outcomesJson).toContain("pending");
  });

  it("reconciles approved changes on reconnect without duplicates", async () => {
    provider.faults.outage = true;
    await reconcileProjection(provider, store, [fixtureProjection("svc-a", 1)]);
    provider.faults.outage = false;
    // Reconnect: reconcile the same approved desired state repeatedly.
    await reconcileProjection(provider, store, [fixtureProjection("svc-a", 1)]);
    await reconcileProjection(provider, store, [fixtureProjection("svc-a", 1)]);
    const observed = await provider.observe();
    expect(observed.owned).toHaveLength(1); // no duplicate resources
    expect(store.get("svc-a")?.state).toBe("active");
  });
});

describe("confirmation and public exposure", () => {
  it("never applies access-expanding changes without a covering confirmation", async () => {
    const desired = [
      fixtureProjection("svc-a", 1, { accessExpanding: true }),
    ];
    // Reconciliation without confirmation skips the expanding change.
    const skipped = await reconcileProjection(provider, store, desired, null);
    expect(skipped.outcomes[0].status).toBe("skipped");
    expect(skipped.record.status).toBe("pending");
    const observed = await provider.observe();
    expect(observed.owned).toHaveLength(0); // nothing silently published
    expect(store.get("svc-a")).toBeUndefined();
    // An explicit confirmation applies it.
    const confirmed = await confirmAndApply(desired);
    expect(confirmed.outcomes[0].status).toBe("applied");
    expect(store.get("svc-a")?.state).toBe("active");
  });

  it("refuses apply with an invalid, spent, or non-covering token", async () => {
    const desired = [fixtureProjection("svc-a", 1, { accessExpanding: true })];
    const { plan } = await planProjection(provider, store, desired);
    const planJson = JSON.stringify(plan);
    const token = await provider.confirm(planJson);
    await expect(provider.apply(planJson, "not-a-token")).rejects.toThrow();
    await expect(provider.apply(JSON.stringify({ ...plan, desiredRevision: 99 }), token.token)).rejects.toThrow();
    await provider.apply(planJson, token.token);
    await expect(provider.apply(planJson, token.token)).rejects.toThrow(); // single-use
  });

  it("keeps a local lockdown authoritative across an outage and reconnection", async () => {
    await confirmAndApply([fixtureProjection("svc-a", 1)]);
    provider.faults.outage = true;
    const lockdown = await revokeProjection(provider, store, ["svc-a"]);
    expect(lockdown.outcomes[0].status).toBe("failed");
    expect(store.get("svc-a")?.state).toBe("revoked");
    expect(lockdown.record.status).toBe("failed");
    // Reconnect: the revoked resource is removed from the provider even
    // though the revocation happened while unreachable.
    provider.faults.outage = false;
    const reconciled = await reconcileProjection(provider, store, []);
    expect(reconciled.outcomes.find((o) => o.kind === "delete")?.status).toBe(
      "applied",
    );
    expect(store.get("svc-a")).toBeUndefined();
    const observed = await provider.observe();
    expect(observed.owned).toHaveLength(0);
  });
});

describe("revocation authority", () => {
  /** Revoke during an outage so the remote removal stays failed. */
  async function revokeDuringOutage(localId: string) {
    provider.faults.outage = true;
    const lockdown = await revokeProjection(provider, store, [localId]);
    expect(lockdown.outcomes[0].status).toBe("failed");
    expect(store.get(localId)?.state).toBe("revoked");
    provider.faults.outage = false;
  }

  it("retries the failed removal of a revoked mapping even while it is still desired", async () => {
    await confirmAndApply([fixtureProjection("svc-a", 1)]);
    await revokeDuringOutage("svc-a");
    // The resource is still desired, but the revoked mapping is authoritative:
    // reconcile retries the removal instead of silently ignoring it.
    const reconciled = await reconcileProjection(provider, store, [
      fixtureProjection("svc-a", 1),
    ]);
    const outcome = reconciled.outcomes.find((o) => o.localId === "svc-a");
    expect(outcome?.kind).toBe("delete");
    expect(outcome?.status).toBe("applied");
    expect(store.get("svc-a")).toBeUndefined();
    const observed = await provider.observe();
    expect(observed.owned).toHaveLength(0);
  });

  it("records an honest pending failure while the revoked removal keeps failing", async () => {
    await confirmAndApply([fixtureProjection("svc-a", 1)]);
    provider.faults.outage = true;
    await revokeProjection(provider, store, ["svc-a"]);
    // Still unreachable during reconciliation: the removal retry is attempted
    // and recorded, never dropped.
    const reconciled = await reconcileProjection(provider, store, [
      fixtureProjection("svc-a", 1),
    ]);
    const outcome = reconciled.outcomes.find((o) => o.localId === "svc-a");
    expect(outcome?.kind).toBe("delete");
    expect(outcome?.status).toBe("pending");
    expect(reconciled.record.status).toBe("pending");
    expect(store.get("svc-a")?.state).toBe("revoked");
    // The retry stays queued: once reachable, the removal is applied.
    provider.faults.outage = false;
    const retried = await reconcileProjection(provider, store, [
      fixtureProjection("svc-a", 1),
    ]);
    expect(
      retried.outcomes.find((o) => o.localId === "svc-a")?.status,
    ).toBe("applied");
    expect(store.get("svc-a")).toBeUndefined();
  });

  it("refuses to revive a revoked mapping on a plain revision bump", async () => {
    await confirmAndApply([fixtureProjection("svc-a", 1)]);
    const remoteId = store.get("svc-a")!.remoteId;
    await revokeDuringOutage("svc-a");
    // A newer revision with the resource still desired must not produce an
    // unconfirmed update that reuses the remoteId and springs the mapping
    // back to active; the removal is retried instead.
    const result = await reconcileProjection(provider, store, [
      fixtureProjection("svc-a", 2),
    ]);
    const outcome = result.outcomes.find((o) => o.localId === "svc-a");
    expect(outcome?.kind).toBe("delete");
    expect(outcome?.status).toBe("applied");
    expect(store.get("svc-a")).toBeUndefined();
    const observed = await provider.observe();
    expect(observed.owned.map((o) => o.remoteId)).not.toContain(remoteId);
  });

  it("keeps access-expanding revivals skipped without a fresh confirmation", async () => {
    await confirmAndApply([
      fixtureProjection("svc-a", 1, { accessExpanding: true }),
    ]);
    await revokeDuringOutage("svc-a");
    // After the observed removal, a plain reconciliation of an access-
    // expanding desired state is skipped; only an explicit confirmation may
    // re-establish it.
    const removed = await reconcileProjection(provider, store, [
      fixtureProjection("svc-a", 2, { accessExpanding: true }),
    ]);
    expect(
      removed.outcomes.find((o) => o.kind === "delete")?.status,
    ).toBe("applied");
    const skipped = await reconcileProjection(provider, store, [
      fixtureProjection("svc-a", 2, { accessExpanding: true }),
    ]);
    expect(skipped.outcomes[0].status).toBe("skipped");
    expect(skipped.record.status).toBe("pending");
    const observed = await provider.observe();
    expect(observed.owned).toHaveLength(0); // nothing silently re-published
    // An explicit fresh confirmation re-establishes the resource.
    const confirmed = await confirmAndApply([
      fixtureProjection("svc-a", 2, { accessExpanding: true }),
    ]);
    expect(confirmed.outcomes[0].status).toBe("applied");
    expect(store.get("svc-a")?.state).toBe("active");
  });
});

describe("status summarization", () => {
  it("derives completed/partial/failed/pending from outcomes", () => {
    const base = { localId: "x", remoteId: "r", kind: "create" as const, revision: 1 };
    expect(summarizeStatus([])).toBe("completed");
    expect(
      summarizeStatus([{ ...base, status: "applied" }, { ...base, status: "applied" }]),
    ).toBe("completed");
    expect(
      summarizeStatus([{ ...base, status: "applied" }, { ...base, status: "failed" }]),
    ).toBe("partial");
    expect(summarizeStatus([{ ...base, status: "failed" }])).toBe("failed");
    expect(summarizeStatus([{ ...base, status: "pending" }])).toBe("pending");
    expect(
      summarizeStatus([{ ...base, status: "skipped" }, { ...base, status: "failed" }]),
    ).toBe("failed");
  });
});
