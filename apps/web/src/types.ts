export interface ServiceSpec {
  name: string;
  upstream: { host: string; port: number; protocol: "http" | "https" };
  reachability: "local";
}

export interface Service {
  id: string;
  spec: ServiceSpec;
  desiredRevision: number;
  appliedRevision: number | null;
  status: "draft" | "pending" | "applied" | "error";
  lastError: string | null;
  deleted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PlanChange {
  kind: "add" | "change" | "remove";
  serviceId: string;
  name: string;
  detail: string;
  accessExpanding: boolean;
}

export interface Plan {
  desiredRevision: number;
  changes: PlanChange[];
  refusals: string[];
  accessExpanding: boolean;
  confirmToken: string;
  tokenExpiresAt: string;
}

export interface ObservedRouter {
  name: string;
  enabled: boolean;
}

export interface ProductState {
  desiredRevision: number;
  appliedRevision: number | null;
  exposure: {
    localOnly: boolean;
    nonLoopbackBinds: { source: string; bind: string; role: string }[];
  };
  services: Service[];
  proxy: {
    component: {
      name: string;
      version: string;
      artifactDigest: string;
      state: string;
      installedAt: string;
      statePath: string | null;
    } | null;
    health: { reachable: boolean; detail: string; checkedAt: string } | null;
    observedRouters: ObservedRouter[];
    drift: string[];
  };
  setupComplete: boolean;
}

export interface CatalogVersionView {
  version: string;
  status: string;
  withheldReason?: string;
  qualification?: string;
  group?: string;
  constraints?: {
    minAppVersion?: string;
    maxAppVersion?: string;
    notes?: string;
  };
  platforms: { platform: string; sha256: string }[];
}

export interface CatalogComponentView {
  name: string;
  installed: { version: string; artifactDigest: string; state: string } | null;
  versions: CatalogVersionView[];
}

export interface CatalogExposure {
  appVersion: string;
  catalog: {
    available: boolean;
    revision: string | null;
    generatedAt: string | null;
    catalogVersion: number | null;
    fromCache: boolean;
    errors: string[];
  };
  components: CatalogComponentView[];
}

export interface UpdatePlanView {
  kind: "component-update";
  component: string;
  fromVersion: string | null;
  toVersion: string;
  platform: string;
  artifactDigest: string;
  catalogRevision: string;
  appVersion: string;
  constraints: {
    minAppVersion?: string;
    maxAppVersion?: string;
    appVersionSatisfiesMin: boolean;
    appVersionSatisfiesMax: boolean;
  };
  group: { name: string; members: string[]; memberStatuses: Record<string, string> } | null;
  confirmToken: string;
  tokenExpiresAt: string;
}

/** Result of an apply attempt, exactly as recorded by the backend. Status is
 *  observation-based: "applied" only when the proxy itself reported the
 *  target version; "selected" means the selection is recorded but NOT an
 *  update; refused/failed carry their recorded reasons. */
export interface UpdateApplyOutcome {
  status: "applied" | "selected" | "failed" | "refused";
  component: string;
  fromVersion: string | null;
  toVersion: string;
  artifactDigest: string;
  observed: { componentVersion: string | null; healthReachable: boolean; detail: string } | null;
  error: string | null;
}

export interface UpdateHistoryEntry {
  id: string;
  status: string;
  component: string;
  fromVersion: string | null;
  toVersion: string;
  artifactDigest: string;
  platform: string | null;
  /** Observed exactly as recorded; null when the operation carries no observation. */
  observed: { componentVersion: string | null; healthReachable: boolean; detail: string } | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}