import type { CatalogExposure, Plan, ProductState, Service, ServiceSpec, UpdateHistoryEntry, UpdatePlanView } from "./types";

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
  }
  return body as T;
}

export const api = {
  authStatus: () => req<{ setupComplete: boolean; authenticated: boolean; appVersion: string }>("/api/auth/status"),
  setup: (password: string) => req<{ ok: boolean }>("/api/auth/setup", { method: "POST", body: JSON.stringify({ password }) }),
  login: (password: string) => req<{ ok: boolean }>("/api/auth/login", { method: "POST", body: JSON.stringify({ password }) }),
  logout: () => req<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  state: () => req<ProductState>("/api/state"),
  plan: () => req<Plan>("/api/plan"),
  apply: (confirmToken: string) =>
    req<{ operation: { status: string }; observedRouters: { name: string; enabled: boolean }[]; error?: string }>(
      "/api/apply",
      { method: "POST", body: JSON.stringify({ confirmToken }) },
    ),
  createService: (spec: ServiceSpec) =>
    req<{ service: Service }>("/api/services", { method: "POST", body: JSON.stringify({ spec }) }),
  updateService: (id: string, spec: ServiceSpec) =>
    req<{ service: Service }>(`/api/services/${id}`, { method: "PUT", body: JSON.stringify({ spec }) }),
  deleteService: (id: string) => req<{ service: Service }>(`/api/services/${id}`, { method: "DELETE" }),
  createBackup: () => req<{ path: string }>("/api/backup", { method: "POST" }),
  catalog: () => req<CatalogExposure>("/api/catalog"),
  planUpdate: (component: string, version: string, platform = "linux_amd64") =>
    req<UpdatePlanView>("/api/updates/plan", {
      method: "POST",
      body: JSON.stringify({ component, version, platform }),
    }),
  applyUpdate: async (confirmToken: string) => {
    // Refused/failed applies carry their honest reason inside `result`, so
    // surface that instead of a bare HTTP status.
    const res = await fetch("/api/updates/apply", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmToken }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      result?: { status: string; error: string | null };
      error?: string;
    };
    if (!res.ok) {
      throw new Error(body.result?.error ?? body.error ?? `HTTP ${res.status}`);
    }
    return body as { result: { status: string; error: string | null; observed: { healthReachable: boolean } | null } };
  },
  updateHistory: () => req<{ updates: UpdateHistoryEntry[] }>("/api/updates/history"),
};