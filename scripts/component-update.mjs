#!/usr/bin/env node
/**
 * Component-only update through catalog metadata.
 *
 * Demonstrates the core requirement from docs/updates.md: with the Ochotona
 * application version FIXED, a qualified original component version can be
 * discovered in independently versioned catalog metadata, verified by exact
 * digest, constrained by coupled-group/app-version checks, and installed.
 * A withheld or incompatible candidate is refused without touching the
 * working installation.
 *
 * Not implemented here (and not authorized by the development task):
 * catalog publishing/signing infrastructure, automatic live updates, and
 * applying updates to externally managed providers.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadCatalogFile, resolveCandidate } from "../apps/server/dist/catalog.js";
import { ensureArtifact } from "../apps/server/dist/traefik.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const catalogPath = path.resolve(arg("catalog", path.join(ROOT, "catalog", "catalog.json")));
const component = arg("component", "traefik");
const targetVersion = arg("to", null);
const platform = arg("platform", "linux_amd64");
const stateDir = path.resolve(arg("state-dir", path.join(ROOT, ".ochotona")));
const appVersion = JSON.parse(
  fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
).version;

if (!targetVersion) {
  console.error("Usage: component-update.mjs --component traefik --to X.Y.Z [--state-dir dir]");
  process.exit(2);
}

// 1. Load catalog (offline/corrupt revisions fall back to the cached copy).
const loaded = loadCatalogFile(catalogPath);
if (!loaded.catalog) {
  console.error(`REFUSED: catalog unavailable and no valid cache: ${loaded.errors.join("; ")}`);
  process.exit(1);
}
if (loaded.fromCache) {
  console.log(`NOTE: using cached catalog revision ${loaded.catalog.revision} (offline or invalid catalog); errors: ${loaded.errors.join("; ")}`);
} else {
  console.log(`catalog revision: ${loaded.catalog.revision}`);
}

// 2. Resolve the candidate against constraints. Application version is fixed.
const resolved = resolveCandidate(loaded.catalog, {
  component, version: targetVersion, platform, appVersion,
});
if (!resolved.ok) {
  console.error(`REFUSED: ${resolved.reasons.join("; ")}`);
  console.error("The working installation is unchanged.");
  process.exit(1);
}
const entry = resolved.entry;
const artifact = entry.platforms[platform];

// 3. Coupled-component group check. All members of a group must be qualified
//    together; a group with unqualified members blocks the update.
const groupName = entry.group;
if (groupName) {
  const members = loaded.catalog.groups?.[groupName] ?? [component];
  const unqualified = members.filter((m) =>
    m === component
      ? entry.status !== "qualified"
      : loaded.catalog.components[m]?.[targetVersion]?.status !== "qualified",
  );
  if (unqualified.length > 0) {
    console.error(`REFUSED: coupled group '${groupName}' has unqualified members: ${unqualified.join(", ")}`);
    process.exit(1);
  }
  console.log(`coupled group '${groupName}' fully qualified for this update`);
}

// 4. Verify and install the artifact (digest-checked; cached artifacts work
//    offline once present).
const cfg = { componentsDir: path.join(stateDir, "components") };
let installed;
try {
  installed = ensureArtifact(cfg, { version: targetVersion, url: artifact.url, sha256: artifact.sha256, platform });
} catch (err) {
  console.error(`REFUSED: artifact verification/installation failed: ${err.message}`);
  console.error("The working installation is unchanged.");
  process.exit(1);
}

// 5. Record the selection; the application consumes it on its next start.
const selection = {
  component,
  version: targetVersion,
  artifactDigest: installed.digest,
  url: artifact.url,
  platform,
  catalogRevision: loaded.catalog.revision,
  appVersionAtSelection: appVersion,
  selectedAt: new Date().toISOString(),
};
const selectionPath = path.join(stateDir, "components", "selection.json");
fs.mkdirSync(path.dirname(selectionPath), { recursive: true });
fs.writeFileSync(selectionPath, JSON.stringify(selection, null, 2) + "\n");

console.log(`SELECTED: ${component} ${targetVersion}`);
console.log(`  digest: ${installed.digest}`);
console.log(`  catalog revision: ${loaded.catalog.revision}`);
console.log(`  application version unchanged: ${appVersion}`);
console.log(`  selection recorded at ${selectionPath}`);
console.log("Restart the application to run the selected component version.");
console.log("Recovery: restore the pre-update backup and re-select the previous version if needed.");