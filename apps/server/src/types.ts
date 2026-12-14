/**
 * Core Ochotona domain types.
 *
 * The local model is the single writable authority for desired state.
 * Desired revisions, planned operations, and observed (applied) state are
 * tracked separately; a configuration write is not proof of enforcement.
 */

export type Reachability = "local";

/** Upstream protocol Ochotona will proxy to. Not the client-facing scheme. */
export type UpstreamProtocol = "http" | "https";

export interface ServiceSpec {
  /** Unique local name, DNS-label compatible: [a-z0-9](-[a-z0-9])* */
  name: string;
  upstream: {
    host: string;
    port: number;
    protocol: UpstreamProtocol;
  };
  /**
   * Requested reachability. Only "local" is supported in this slice and is
   * enforced by binding the managed proxy to a local address. "public" is an
   * explicit, documented refusal rather than a silently dropped protection.
   */
  reachability: Reachability;
}

export type ServiceStatus =
  | "draft" // created/edited, never applied
  | "pending" // planned, awaiting confirmation/apply
  | "applied" // observed applied at appliedRevision
  | "revoked" // emergency-revoked; routing removed, recovery requires explicit confirmation
  | "error"; // last apply attempt failed

export interface Service {
  id: string;
  spec: ServiceSpec;
  /** Global monotonic desired-state revision last touched by this service. */
  desiredRevision: number;
  /** Global revision whose rendered state was last observed applied. */
  appliedRevision: number | null;
  status: ServiceStatus;
  lastError: string | null;
  deleted: boolean;
  /** Emergency revocation marker, distinct from deletion: the service is
   *  kept, but its routing must stay removed until an explicit recovery. */
  revoked: boolean;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ChangeKind = "add" | "change" | "remove";

export interface PlanChange {
  kind: ChangeKind;
  serviceId: string;
  name: string;
  /** Human-readable summary of the concrete proxy change. */
  detail: string;
  /** True when the change grants or widens network reachability. */
  accessExpanding: boolean;
}

export interface Plan {
  /** Global desired revision the plan was computed from. */
  desiredRevision: number;
  changes: PlanChange[];
  /** Explicit refusals (unsupported protections), never silently dropped. */
  refusals: string[];
  accessExpanding: boolean;
  /** Token required by /apply; bound to plan content and expiry. */
  confirmToken: string;
  tokenExpiresAt: string;
}

export type OperationStatus = "planned" | "applied" | "failed";

export interface ObservedRouter {
  name: string;
  enabled: boolean;
  /** Upstream URL observed from the proxy's own API, when available. */
  observedUpstream?: string;
}

export interface Operation {
  id: string;
  kind:
    | "apply"
    | "backup"
    | "restore"
    | "component-update"
    | "emergency-revoke"
    | "recovery";
  status: OperationStatus;
  planJson: string | null;
  observedJson: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface ComponentRecord {
  name: string;
  version: string;
  /** SHA-256 of the verified artifact that produced this installation. */
  artifactDigest: string;
  state: "installed" | "running" | "stopped" | "error";
  installedAt: string;
  /** Where the persistent state of the component lives, if any. */
  statePath: string | null;
}

export interface ProxyHealth {
  reachable: boolean;
  /** Version reported by the proxy itself via /api/overview, or null when
   *  it could not be read. Never a desired/target value. */
  version: string | null;
  detail: string;
  checkedAt: string;
}

export interface ProductState {
  desiredRevision: number;
  appliedRevision: number | null;
  /**
   * Honest reporting of the configured listen surfaces. localOnly is true
   * only when every bind is a loopback address; non-loopback binds require
   * an explicit opt-in and are then listed here rather than implied local.
   */
  exposure: {
    localOnly: boolean;
    nonLoopbackBinds: { source: string; bind: string; role: string }[];
  };
  services: Service[];
  proxy: {
    component: ComponentRecord | null;
    health: ProxyHealth | null;
    observedRouters: ObservedRouter[];
    drift: string[];
  };
  setupComplete: boolean;
}