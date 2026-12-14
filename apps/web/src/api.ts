import type { Plan, ProductState, Service, ServiceSpec } from "./types";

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
};