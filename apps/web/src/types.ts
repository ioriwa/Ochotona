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