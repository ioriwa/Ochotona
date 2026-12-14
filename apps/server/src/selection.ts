import fs from "node:fs";
import path from "node:path";
import type { TraefikArtifact } from "./traefik.js";

/**
 * The application consumes the component selection written by the
 * catalog-driven update tooling (scripts/component-update.mjs). The
 * application's own version stays fixed across component updates; only the
 * selected artifact changes.
 */
export function loadSelection(componentsDir: string): TraefikArtifact | null {
  const p = path.join(componentsDir, "selection.json");
  if (!fs.existsSync(p)) return null;
  try {
    const s = JSON.parse(fs.readFileSync(p, "utf8")) as Record<string, unknown>;
    if (
      s.component === "traefik" &&
      typeof s.version === "string" &&
      typeof s.url === "string" &&
      typeof s.artifactDigest === "string" &&
      typeof s.platform === "string"
    ) {
      return { version: s.version, url: s.url, sha256: s.artifactDigest, platform: s.platform };
    }
  } catch {
    // Invalid selection: fall back to the built-in default.
  }
  return null;
}