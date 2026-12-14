import { describe, it, expect } from "vitest";
import { renderDynamicConfig, renderDynamicConfigYaml, LOCAL_DOMAIN } from "./render.js";
import type { Service } from "./types.js";

function svc(name: string, host = "10.0.0.5", port = 3000, deleted = false): Service {
  return {
    id: `id-${name}`,
    spec: { name, upstream: { host, port, protocol: "http" }, reachability: "local" },
    desiredRevision: 1,
    appliedRevision: null,
    status: "draft",
    lastError: null,
    deleted,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

describe("renderDynamicConfig", () => {
  it("renders an empty config with no services", () => {
    const cfg = renderDynamicConfig([]);
    expect(cfg.http.routers).toEqual({});
    expect(cfg.http.services).toEqual({});
  });

  it("renders router and backend for a service", () => {
    const cfg = renderDynamicConfig([svc("docs")]);
    expect(cfg.http.routers["ochotona-docs"]).toEqual({
      rule: `Host(\`docs.${LOCAL_DOMAIN}\`)`,
      service: "ochotona-docs",
      entryPoints: ["web"],
    });
    expect(cfg.http.services["ochotona-docs"].loadBalancer.servers[0].url).toBe(
      "http://10.0.0.5:3000",
    );
  });

  it("excludes deleted services", () => {
    const cfg = renderDynamicConfig([svc("gone", "10.0.0.5", 3000, true)]);
    expect(cfg.http.routers).toEqual({});
  });

  it("supports https upstreams", () => {
    const s = svc("secure");
    s.spec.upstream.protocol = "https";
    const cfg = renderDynamicConfig([s]);
    expect(cfg.http.services["ochotona-secure"].loadBalancer.servers[0].url).toBe(
      "https://10.0.0.5:3000",
    );
  });

  it("yaml output is parseable and contains the rule", async () => {
    const { parse } = await import("yaml");
    const yaml = renderDynamicConfigYaml([svc("docs")]);
    const parsed = parse(yaml) as ReturnType<typeof renderDynamicConfig>;
    expect(parsed.http.routers["ochotona-docs"].rule).toContain("docs.ochotona.local");
  });
});