import { stringify } from "yaml";
import type { Service } from "./types.js";

/**
 * Renders the Traefik file-provider dynamic configuration from the desired
 * service model. Pure function: no I/O, fully unit-testable.
 *
 * Ownership rule: Ochotona only ever renders routers/services whose name is
 * prefixed with `ochotona-`. It must not claim or touch unrelated objects.
 */

export const ROUTER_PREFIX = "ochotona-";
export const SERVICE_PREFIX = "ochotona-";

/** Local domain suffix used for Host-rule routing. Configurable by the user
 * via the local DNS setup path; the suffix itself is not access control. */
export const LOCAL_DOMAIN = "ochotona.local";

export interface TraefikDynamicConfig {
  http: {
    routers: Record<
      string,
      {
        rule: string;
        service: string;
        entryPoints: string[];
      }
    >;
    services: Record<
      string,
      {
        loadBalancer: {
          passHostHeader: boolean;
          servers: { url: string }[];
        };
      }
    >;
  };
}

export function renderDynamicConfig(services: Service[]): TraefikDynamicConfig {
  // Revoked services are excluded alongside deleted ones: an emergency
  // revocation must remove the routing immediately and no render path may
  // re-emit it. Re-exposure happens only through the confirmed plan/apply
  // flow after an explicit recovery.
  const active = services.filter((s) => !s.deleted && !s.revoked);
  const routers: TraefikDynamicConfig["http"]["routers"] = {};
  const lbServices: TraefikDynamicConfig["http"]["services"] = {};
  for (const service of active) {
    const routerName = `${ROUTER_PREFIX}${service.spec.name}`;
    const backendName = `${SERVICE_PREFIX}${service.spec.name}`;
    routers[routerName] = {
      rule: `Host(\`${service.spec.name}.${LOCAL_DOMAIN}\`)`,
      service: backendName,
      entryPoints: ["web"],
    };
    lbServices[backendName] = {
      loadBalancer: {
        passHostHeader: false,
        servers: [
          {
            url: `${service.spec.upstream.protocol}://${service.spec.upstream.host}:${service.spec.upstream.port}`,
          },
        ],
      },
    };
  }
  return { http: { routers, services: lbServices } };
}

export function renderDynamicConfigYaml(services: Service[]): string {
  return stringify(renderDynamicConfig(services), {
    lineWidth: 0,
  });
}