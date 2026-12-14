/**
 * Synthetic fixture provider — OFFLINE TEST DOUBLE ONLY.
 *
 * This is deliberately, obviously not a real provider: fixed provider id
 * "synthetic-fixture", deterministic synthetic resource ids, no domains, no
 * accounts, no network, no credentials, and explicit fault-injection knobs.
 * It exists to exercise the adapter contract and the failure-test matrix from
 * docs/synchronization.md without any live provider. Real adapters (milestone
 * 4) implement the same RemoteAccessAdapter contract against verified
 * provider APIs; this class must never be treated as a reference for a real
 * provider's behavior.
 */

import crypto from "node:crypto";
import type {
  AdapterCapabilities,
  CapabilityDiscovery,
  ConfirmToken,
  LocalResourceId,
  ObservedRemoteState,
  OperationOutcome,
  ProjectionChange,
  RemoteAccessAdapter,
  RemoteOperationStatus,
  RemotePlan,
  RemoteResourceId,
  ResourceProjection,
  OwnershipRecord,
} from "./types.js";
import { summarizeStatus } from "./ownership.js";

const TOKEN_TTL_MS = 10 * 60 * 1000;

interface FixtureResource {
  remoteId: RemoteResourceId;
  localId: LocalResourceId;
  revision: number;
  spec: ResourceProjection["spec"];
}

/** Control knobs for the failure matrix; all offline and explicit. */
export interface FixtureFaults {
  /** Provider unreachable: observe reports it, mutations are not attempted. */
  outage: boolean;
  /** Local ids whose create/update calls fail (partial-failure injection). */
  failMutationsFor: Set<LocalResourceId>;
  /** Local ids whose delete calls fail (deletion-deferral injection). */
  failDeletesFor: Set<LocalResourceId>;
}

export class SyntheticFixtureProvider implements RemoteAccessAdapter {
  readonly providerId = "synthetic-fixture";

  private resources = new Map<RemoteResourceId, FixtureResource>();
  private tokens = new Map<string, ConfirmToken & { planJson: string }>();
  private nextSeq = 1;
  readonly faults: FixtureFaults = {
    outage: false,
    failMutationsFor: new Set(),
    failDeletesFor: new Set(),
  };

  /** Test helper: reset all provider state and faults. */
  reset(): void {
    this.resources.clear();
    this.tokens.clear();
    this.nextSeq = 1;
    this.faults.outage = false;
    this.faults.failMutationsFor.clear();
    this.faults.failDeletesFor.clear();
  }

  async discoverCapabilities(): Promise<CapabilityDiscovery> {
    return {
      providerId: this.providerId,
      providerVersion: "fixture-0",
      // Milestone 4 must record real edition/provenance; the fixture does not
      // fabricate them.
      edition: null,
      apiProvenance: null,
      capabilities: {
        observedStateReadback: true,
        snapshotReconcile: true,
        idempotencyKeys: false,
        deletion: true,
      } satisfies AdapterCapabilities,
    };
  }

  async plan(
    desired: ResourceProjection[],
    ownership: OwnershipRecord[],
    observed: ObservedRemoteState,
  ): Promise<RemotePlan> {
    const ownedByLocal = new Map(ownership.map((o) => [o.localId, o]));
    const observedByRemote = new Map(observed.owned.map((o) => [o.remoteId, o]));
    const desiredLocalIds = new Set(desired.map((d) => d.localId));
    const changes: ProjectionChange[] = [];
    const desiredRevision =
      desired.length > 0 ? Math.max(...desired.map((d) => d.revision)) : 0;

    for (const d of desired) {
      const mapping = ownedByLocal.get(d.localId);
      if (!mapping) {
        changes.push({
          kind: "create",
          localId: d.localId,
          remoteId: null,
          projection: d,
          accessExpanding: d.spec.accessExpanding,
        });
        continue;
      }
      // Non-active mappings (revoked, deletion-pending) are not authoritative:
      // never produce an update that reuses the mapping, and retry the pending
      // removal instead (revoked->active needs a fresh explicit confirmation,
      // never a plain revision bump).
      if (mapping.state !== "active") {
        changes.push({
          kind: "delete",
          localId: d.localId,
          remoteId: mapping.remoteId,
          projection: null,
          accessExpanding: false,
        });
        continue;
      }
      const held = mapping.remoteId ? observedByRemote.get(mapping.remoteId) : undefined;
      if (!held || held.revision < d.revision) {
        changes.push({
          kind: "update",
          localId: d.localId,
          remoteId: mapping.remoteId,
          projection: d,
          accessExpanding: d.spec.accessExpanding,
        });
      }
    }
    // Deletions: owned resources with no desired projection, including
    // deferred deletions from earlier failed attempts (durable deletion
    // bookkeeping lives in the ownership mapping, not just here).
    for (const o of ownership) {
      if (desiredLocalIds.has(o.localId)) continue;
      // Non-active mappings that are still desired already emitted their
      // pending-removal retry above; here they are retried like any other
      // deferred deletion.
      changes.push({
        kind: "delete",
        localId: o.localId,
        remoteId: o.remoteId,
        projection: null,
        accessExpanding: false,
      });
    }

    const refusals: string[] = [];
    return {
      providerId: this.providerId,
      desiredRevision,
      changes,
      refusals,
      requiresConfirmation: changes.some((c) => c.accessExpanding),
    };
  }

  async confirm(planJson: string): Promise<ConfirmToken> {
    const token = crypto.randomBytes(16).toString("hex");
    const now = Date.now();
    const record: ConfirmToken = {
      token,
      planJson,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + TOKEN_TTL_MS).toISOString(),
      used: false,
    };
    this.tokens.set(token, { ...record });
    return record;
  }

  async apply(
    planJson: string,
    token: string | null,
  ): Promise<{ outcomes: OperationOutcome[]; status: RemoteOperationStatus }> {
    const plan = JSON.parse(planJson) as RemotePlan;
    const needsConfirmation = plan.changes.some((c) => c.accessExpanding);
    if (needsConfirmation) {
      const record = token ? this.tokens.get(token) : undefined;
      if (!record || record.used || Date.parse(record.expiresAt) < Date.now()) {
        throw new Error("access-expanding plan requires a valid confirm token");
      }
      if (record.planJson !== planJson) {
        throw new Error("confirm token does not cover this plan");
      }
      record.used = true; // spent even when the apply partially fails
    }
    return this.execute(plan);
  }

  async reconcile(
    desired: ResourceProjection[],
    ownership: OwnershipRecord[],
    confirmToken: string | null,
  ): Promise<{ outcomes: OperationOutcome[]; status: RemoteOperationStatus }> {
    const observed = await this.observe();
    const plan = await this.plan(desired, ownership, observed);
    const tokenValid = confirmToken ? this.isTokenUsable(confirmToken, JSON.stringify(plan)) : false;
    const outcomes: OperationOutcome[] = [];
    const applyable: RemotePlan = { ...plan, changes: [] };
    for (const change of plan.changes) {
      if (change.accessExpanding && !tokenValid) {
        // Reconciliation never publishes access-expanding changes without an
        // explicit confirmation covering them.
        outcomes.push({
          localId: change.localId,
          remoteId: change.remoteId,
          kind: change.kind,
          revision: change.projection?.revision ?? 0,
          status: "skipped",
          error: "access-expanding change requires explicit confirmation",
        });
        continue;
      }
      applyable.changes.push(change);
    }
    if (applyable.changes.length > 0) {
      const result = await this.apply(
        JSON.stringify(applyable),
        tokenValid ? confirmToken : null,
      );
      outcomes.push(...result.outcomes);
    }
    return { outcomes, status: summarizeStatus(outcomes) };
  }

  private isTokenUsable(token: string, planJson: string): boolean {
    const record = this.tokens.get(token);
    return Boolean(
      record &&
        !record.used &&
        Date.parse(record.expiresAt) >= Date.now() &&
        record.planJson === planJson,
    );
  }

  async observe(): Promise<ObservedRemoteState> {
    const checkedAt = new Date().toISOString();
    if (this.faults.outage) {
      return {
        reachable: false,
        detail: "synthetic fixture outage injected",
        owned: [],
        checkedAt,
      };
    }
    return {
      reachable: true,
      detail: "synthetic fixture reachable",
      owned: [...this.resources.values()].map((r) => ({
        remoteId: r.remoteId,
        revision: r.revision,
        spec: r.spec,
      })),
      checkedAt,
    };
  }

  async revoke(localIds: LocalResourceId[]): Promise<{ outcomes: OperationOutcome[] }> {
    const outcomes: OperationOutcome[] = [];
    for (const localId of localIds) {
      const resource = [...this.resources.values()].find((r) => r.localId === localId);
      if (!resource) continue;
      if (this.faults.outage || this.faults.failDeletesFor.has(localId)) {
        outcomes.push({
          localId,
          remoteId: resource.remoteId,
          kind: "delete",
          revision: resource.revision,
          status: "failed",
          error: "revocation could not reach the provider",
        });
        continue;
      }
      this.resources.delete(resource.remoteId);
      outcomes.push({
        localId,
        remoteId: resource.remoteId,
        kind: "delete",
        revision: resource.revision,
        status: "applied",
        observedRevision: 0,
      });
    }
    return { outcomes };
  }

  private async execute(
    plan: RemotePlan,
  ): Promise<{ outcomes: OperationOutcome[]; status: RemoteOperationStatus }> {
    const outcomes: OperationOutcome[] = [];
    for (const change of plan.changes) {
      const base = {
        localId: change.localId,
        remoteId: change.remoteId,
        kind: change.kind,
        revision: change.projection?.revision ?? 0,
      };
      if (this.faults.outage) {
        // Not attempted: stays pending, retriable after reconnection.
        outcomes.push({ ...base, status: "pending", error: "provider unreachable" });
        continue;
      }
      if (change.kind === "delete") {
        if (this.faults.failDeletesFor.has(change.localId)) {
          outcomes.push({
            ...base,
            status: "failed",
            error: "deletion refused by fixture fault injection",
          });
          continue;
        }
        this.resources.delete(change.remoteId as RemoteResourceId);
        outcomes.push({ ...base, status: "applied", observedRevision: 0 });
        continue;
      }
      if (this.faults.failMutationsFor.has(change.localId)) {
        outcomes.push({
          ...base,
          status: "failed",
          error: "mutation refused by fixture fault injection",
        });
        continue;
      }
      const projection = change.projection as ResourceProjection;
      // Stale-revision rejection at the provider boundary: an update or
      // create with a revision older than the held one never overwrites it.
      if (change.remoteId) {
        const held = this.resources.get(change.remoteId);
        if (held && held.revision > projection.revision) {
          outcomes.push({
            ...base,
            remoteId: change.remoteId,
            status: "stale",
            observedRevision: held.revision,
            error: `stale revision ${projection.revision} < held ${held.revision}`,
          });
          continue;
        }
      }
      const remoteId =
        change.remoteId ?? `${this.providerId}-res-${this.nextSeq++}`;
      this.resources.set(remoteId, {
        remoteId,
        localId: projection.localId,
        revision: projection.revision,
        spec: projection.spec,
      });
      outcomes.push({
        ...base,
        remoteId,
        status: "applied",
        observedRevision: projection.revision,
      });
    }
    return { outcomes, status: summarizeStatus(outcomes) };
  }
}

/** Convenience projection factory for tests; local ids stay synthetic. */
export function fixtureProjection(
  localId: LocalResourceId,
  revision: number,
  opts: { accessExpanding?: boolean } = {},
): ResourceProjection {
  return {
    localId,
    providerId: "synthetic-fixture",
    revision,
    spec: {
      kind: "reverse-proxy-site",
      payload: { synthetic: true, name: localId },
      accessExpanding: opts.accessExpanding ?? false,
    },
  };
}
