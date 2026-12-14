import { describe, it, expect, vi, afterEach } from "vitest";
import { api } from "./api";

/**
 * Minimal smoke checks for the UI's API client contract (U4). The full UI is
 * verified by build + the manual click-through in docs/e2e-verification.md;
 * these tests only pin the request/response handling the honest-status
 * display depends on:
 *  - server error messages surface verbatim,
 *  - the update-plan request body matches the backend contract,
 *  - refused/failed apply outcomes (409/502 with a recorded `result`) are
 *    returned as outcomes instead of collapsing into a bare HTTP error,
 *  - responses without a recorded outcome still throw.
 */

interface FakeResponse {
  ok: boolean;
  status: number;
  body: unknown;
}

function stubFetch(response: FakeResponse) {
  const fn = vi.fn(async () => ({
    ok: response.ok,
    status: response.status,
    json: async () => response.body,
  }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("api client contract (smoke)", () => {
  it("parses successful JSON responses", async () => {
    stubFetch({ ok: true, status: 200, body: { ok: true, appVersion: "0.1.0", setupComplete: true, authenticated: false } });
    const status = await api.authStatus();
    expect(status.appVersion).toBe("0.1.0");
    expect(status.authenticated).toBe(false);
  });

  it("surfaces server validation errors verbatim", async () => {
    stubFetch({
      ok: false, status: 400,
      body: { error: "upstream.host must be a bare hostname or IPv4 address: characters / ? # @ \\ % and embedded colons are not allowed (no scheme, userinfo, port, query or fragment)" },
    });
    await expect(
      api.createService({ name: "x", upstream: { host: "http://a", port: 80, protocol: "http" }, reachability: "local" }),
    ).rejects.toThrow(/bare hostname or IPv4 address/);
  });

  it("sends the update-plan request body the backend expects", async () => {
    const fn = stubFetch({
      ok: true, status: 200,
      body: { kind: "component-update", component: "traefik", toVersion: "3.8.2", confirmToken: "t", tokenExpiresAt: "x" },
    });
    await api.planUpdate("traefik", "3.8.2");
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/updates/plan");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      component: "traefik", version: "3.8.2", platform: "linux_amd64",
    });
  });

  it("returns a refused apply outcome (409) instead of throwing", async () => {
    const outcome = {
      status: "refused", component: "traefik", fromVersion: "3.8.1", toVersion: "3.8.2",
      artifactDigest: "d", observed: null,
      error: "coupled group 'proxy-stack' is inconsistent at apply time",
    };
    stubFetch({ ok: false, status: 409, body: { result: outcome } });
    const result = await api.applyUpdate("token");
    expect(result.status).toBe("refused");
    expect(result.error).toMatch(/inconsistent at apply time/);
  });

  it("throws when an error response carries no recorded outcome", async () => {
    stubFetch({ ok: false, status: 400, body: { error: "Confirmation token is required" } });
    await expect(api.applyUpdate("")).rejects.toThrow("Confirmation token is required");
  });
});