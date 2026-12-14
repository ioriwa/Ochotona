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

export interface UpdateHistoryEntry {
  id: string;
  status: string;
  component: string;
  fromVersion: string | null;
  toVersion: string;
  artifactDigest: string;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}