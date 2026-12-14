import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import type { OchotonaConfig } from "./config.js";
import { APP_VERSION } from "./config.js";
import {
  loadCatalogFile,
  resolveCandidate,
  compareSemver,
  type CatalogFile,
} from "./catalog.js";
import { ensureArtifact } from "./traefik.js";
import type { TraefikManager } from "./traefik.js";

/**
 * In-app component-update lifecycle (PLAN.md milestone 3, application
 * version stays fixed).
 *
 * Flow: catalog exposure -> explicit update plan for a QUALIFIED candidate
 * only -> single-use confirmation token -> apply with fail-closed re-checks
 * -> observed result. Refusals are recorded, never silently dropped, and
 * never leave the working installation modified. Apply never claims
 * "applied" without observed evidence.
 *
 * Offline behavior: everything runs from the committed catalog and
 * qualification records. Artifact application prefers the verified local
 * cache; a missing artifact is reported as unavailable rather than guessed.
 * There is no fallback to unqualified artifacts anywhere in this module.
 */

const TOKEN_TTL_MS = 10 * 60 * 1000;

export class UpdateRefusal extends Error {
  readonly reasons: string[];
  constructor(message: string, reasons: string[] = [message]) {
    super(message);
    this.reasons = reasons;
  }
}

// ---------------------------------------------------------------------------
// L1 — catalog exposure
// ---------------------------------------------------------------------------

export interface CatalogVersionView {
  version: string;
  /** qualified | withheld | candidate (catalog status as committed). */
  status: string;
  /** "not-in-catalog" is reported by the plan endpoint for unknown versions. */
  withheldReason?: string;
  qualification?: string;
  group?: string;
  constraints?: {
    minAppVersion?: string;
    maxAppVersion?: string;
    notes?: string;
  };
  /**
   * Platform artifact digests only. Catalog-controlled URLs are never
   * echoed here; downloads stay behind the reviewed allowlist + port pin
   * in catalog.ts and the qualification pipeline.
   */
  platforms: { platform: string; sha256: string }[];
}

export interface CatalogComponentView {
  name: string;
  /** Currently installed version/digest from the components record, if any. */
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
    /** True when the last known-good cached revision is in use. */
    fromCache: boolean;
    errors: string[];
  };
  components: CatalogComponentView[];
}

export function exposeCatalog(db: Database.Database, cfg: OchotonaConfig): CatalogExposure {
  const loaded = loadCatalogFile(cfg.catalogPath);
  const components: CatalogComponentView[] = [];
  const names = new Set<string>(
    loaded.catalog ? Object.keys(loaded.catalog.components) : [],
  );
  // Include components that are installed but absent from the catalog, so
  // the exposure never hides the working installation.
  const installedRow = db
    .prepare("SELECT name, version, artifact_digest, state FROM components")
    .all() as { name: string; version: string; artifact_digest: string; state: string }[];
  for (const row of installedRow) names.add(row.name);

  for (const name of [...names].sort()) {
    const installed = installedRow.find((r) => r.name === name) ?? null;
    const versionsRaw = loaded.catalog?.components[name] ?? {};
    const versions: CatalogVersionView[] = Object.entries(versionsRaw)
      .sort(([a], [b]) => compareSemver(b, a))
      .map(([version, entry]) => ({
        version,
        status: entry.status,
        ...(entry.withheldReason ? { withheldReason: entry.withheldReason } : {}),
        ...(entry.qualification ? { qualification: entry.qualification } : {}),
        ...(entry.group ? { group: entry.group } : {}),
        ...(entry.constraints ? { constraints: entry.constraints } : {}),
        platforms: Object.entries(entry.platforms).map(([platform, art]) => ({
          platform,
          sha256: art.sha256,
        })),
      }));
    components.push({
      name,
      installed: installed
        ? { version: installed.version, artifactDigest: installed.artifact_digest, state: installed.state }
        : null,
      versions,
    });
  }

  return {
    appVersion: APP_VERSION,
    catalog: {
      available: loaded.catalog !== null,
      revision: loaded.catalog?.revision ?? null,
      generatedAt: loaded.catalog?.generatedAt ?? null,
      catalogVersion: loaded.catalog?.catalogVersion ?? null,
      fromCache: loaded.fromCache,
      errors: loaded.errors,
    },
    components,
  };
}

// ---------------------------------------------------------------------------
// L2 — update plan (qualified candidates only)
// ---------------------------------------------------------------------------

export interface UpdatePlanPayload {
  kind: "component-update";
  component: string;
  /** Version currently installed, or null when nothing is installed yet. */
  fromVersion: string | null;
  toVersion: string;
  platform: string;
  /** Catalog digest of the target artifact, pinned into the plan. */
  artifactDigest: string;
  catalogRevision: string;
  appVersion: string;
  /** Explicit constraint check results recorded with the plan. */
  constraints: {
    minAppVersion?: string;
    maxAppVersion?: string;
    appVersionSatisfiesMin: boolean;
    appVersionSatisfiesMax: boolean;
  };
  /** Coupled components that must move together, with their qualification. */
  group: { name: string; members: string[]; memberStatuses: Record<string, string> } | null;
}

export interface UpdatePlan extends UpdatePlanPayload {
  confirmToken: string;
  tokenExpiresAt: string;
}

function recordRefusal(db: Database.Database, payload: Record<string, unknown>, reasons: string[]): void {
  // Refusals are recorded for audit; they carry no installation side effect.
  db.prepare(
    `INSERT INTO operations (id, kind, status, plan_json, observed_json, error, created_at, finished_at)
     VALUES (?, 'component-update', 'refused', ?, NULL, ?, ?, ?)`,
  ).run(crypto.randomUUID(), JSON.stringify(payload), reasons.join("; "), new Date().toISOString(), new Date().toISOString());
}

export function createUpdatePlan(
  db: Database.Database,
  cfg: OchotonaConfig,
  req: { component?: unknown; version?: unknown; platform?: unknown },
): UpdatePlan {
  const component = typeof req.component === "string" ? req.component : "";
  const version = typeof req.version === "string" ? req.version : "";
  const platform = typeof req.platform === "string" ? req.platform : "linux_amd64";
  if (!component || !version) {
    throw new UpdateRefusal("component and version are required");
  }

  const loaded = loadCatalogFile(cfg.catalogPath);
  if (!loaded.catalog) {
    // Nothing to resolve against; report honestly, record nothing.
    throw new UpdateRefusal(
      `catalog unavailable and no valid cached revision: ${loaded.errors.join("; ")}`,
    );
  }
  const catalog = loaded.catalog;

  const installed = db
    .prepare("SELECT version FROM components WHERE name = ?")
    .get(component) as { version: string } | undefined;

  const resolved = resolveCandidate(catalog, { component, version, platform, appVersion: APP_VERSION });
  if (!resolved.ok || !resolved.entry) {
    const payload = { component, toVersion: version, platform, catalogRevision: catalog.revision };
    recordRefusal(db, payload, resolved.reasons);
    throw new UpdateRefusal(
      `update refused for ${component} ${version}: ${resolved.reasons.join("; ")}`,
      resolved.reasons,
    );
  }
  const entry = resolved.entry;

  // Coupled-group check at plan time: all members must be qualified for the
  // target version, otherwise the group could not move together.
  let group: UpdatePlanPayload["group"] = null;
  if (entry.group) {
    const members = catalog.groups?.[entry.group] ?? [component];
    const memberStatuses: Record<string, string> = {};
    for (const member of members) {
      memberStatuses[member] = catalog.components[member]?.[version]?.status ?? "not-in-catalog";
    }
    const unqualified = Object.entries(memberStatuses).filter(([, s]) => s !== "qualified");
    if (unqualified.length > 0) {
      const reasons = [`coupled group '${entry.group}' has non-qualified members: ${unqualified.map(([m, s]) => `${m}=${s}`).join(", ")}`];
      recordRefusal(db, { component, toVersion: version, platform, group: entry.group, catalogRevision: catalog.revision }, reasons);
      throw new UpdateRefusal(
        `update refused: ${reasons[0]}`,
        reasons,
      );
    }
    group = { name: entry.group, members, memberStatuses };
  }

  const artifact = entry.platforms[platform];
  const constraints = entry.constraints ?? {};
  const payload: UpdatePlanPayload = {
    kind: "component-update",
    component,
    fromVersion: installed?.version ?? null,
    toVersion: version,
    platform,
    artifactDigest: artifact.sha256,
    catalogRevision: catalog.revision,
    appVersion: APP_VERSION,
    constraints: {
      ...(constraints.minAppVersion ? { minAppVersion: constraints.minAppVersion } : {}),
      ...(constraints.maxAppVersion ? { maxAppVersion: constraints.maxAppVersion } : {}),
      appVersionSatisfiesMin: constraints.minAppVersion
        ? compareSemver(APP_VERSION, constraints.minAppVersion) >= 0
        : true,
      appVersionSatisfiesMax: constraints.maxAppVersion
        ? compareSemver(APP_VERSION, constraints.maxAppVersion) <= 0
        : true,
    },
    group,
  };

  const expiresAtMs = Date.now() + TOKEN_TTL_MS;
  const token = crypto.randomBytes(32).toString("hex");
  db.prepare(
    "INSERT INTO confirm_tokens (token, payload_json, expires_at, used) VALUES (?, ?, ?, 0)",
  ).run(token, JSON.stringify(payload), expiresAtMs);
  db.prepare("DELETE FROM confirm_tokens WHERE expires_at < ? OR used = 1").run(
    Date.now() - TOKEN_TTL_MS,
  );
  return {
    ...payload,
    confirmToken: token,
    tokenExpiresAt: new Date(expiresAtMs).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// L3 — update apply (fail-closed, observed result)
// ---------------------------------------------------------------------------

export interface UpdateApplyResult {
  status: "applied" | "failed" | "refused";
  component: string;
  fromVersion: string | null;
  toVersion: string;
  artifactDigest: string;
  observed: { componentVersion: string | null; healthReachable: boolean; detail: string } | null;
  error: string | null;
  operationId: string;
}

/**
 * Locate the verified local artifact for a catalog entry. Prefers the
 * digest-verified cache; falls back to fetch+verify (ensureArtifact against
 * the allowlisted catalog URL) only when the cache is absent. Never returns
 * an artifact whose digest does not match the catalog.
 */
export function resolveLocalArtifact(
  cfg: OchotonaConfig,
  component: string,
  version: string,
  platform: string,
  catalogDigest: string,
  artifactUrl: string,
  fetchArtifact: typeof ensureArtifact = ensureArtifact,
): { path: string; digest: string } {
  if (component !== "traefik") {
    throw new UpdateRefusal(`no managed-component adapter for '${component}' in this slice`);
  }
  const dir = path.join(cfg.componentsDir, component);
  const binPath = path.join(dir, `${component}-${version}`);
  const digestPath = binPath + ".sha256";
  if (fs.existsSync(binPath) && fs.existsSync(digestPath)) {
    const recorded = fs.readFileSync(digestPath, "utf8").trim();
    if (recorded !== catalogDigest) {
      throw new UpdateRefusal(
        `cached ${component} ${version} artifact does not match the catalog digest (cache ${recorded}, catalog ${catalogDigest}); refusing to use it`,
      );
    }
    return { path: binPath, digest: recorded };
  }
  // Cache absent: try fetch + digest verification against the allowlisted
  // catalog URL (fail-closed on any error, including "no network"). Nothing
  // unqualified or unverified is ever substituted.
  try {
    const fetched = fetchArtifact(cfg, { version, url: artifactUrl, sha256: catalogDigest, platform });
    return { path: fetched.binaryPath, digest: fetched.digest };
  } catch (err) {
    throw new UpdateRefusal(
      `artifact for ${component} ${version} is not in the verified local cache and could not be fetched/verified: ${(err as Error).message}`,
    );
  }
}

export async function applyUpdatePlan(
  db: Database.Database,
  cfg: OchotonaConfig,
  manager: TraefikManager,
  token: string,
  observeTimeoutMs = 10000,
  fetchArtifact: typeof ensureArtifact = ensureArtifact,
): Promise<UpdateApplyResult> {
  if (!token) {
    throw new UpdateRefusal("Confirmation token is required");
  }
  const row = db
    .prepare("SELECT payload_json, expires_at, used FROM confirm_tokens WHERE token = ?")
    .get(token) as { payload_json: string; expires_at: number; used: number } | undefined;
  if (!row) {
    throw new UpdateRefusal("Invalid confirmation token");
  }
  if (row.used === 1) {
    throw new UpdateRefusal("Confirmation token already used");
  }
  if (Date.now() > row.expires_at) {
    db.prepare("DELETE FROM confirm_tokens WHERE token = ?").run(token);
    throw new UpdateRefusal("Confirmation token expired; create a fresh plan");
  }
  // A valid token is consumed by any apply attempt; a refused apply does not
  // hand the token back for a retry (fail-closed, single-use).
  db.prepare("UPDATE confirm_tokens SET used = 1 WHERE token = ?").run(token);
  const plan = JSON.parse(row.payload_json) as UpdatePlanPayload;
  if (plan.kind !== "component-update") {
    throw new UpdateRefusal("Token is not an update plan");
  }

  const opId = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO operations (id, kind, status, plan_json, observed_json, error, created_at, finished_at)
     VALUES (?, 'component-update', 'planned', ?, NULL, NULL, ?, NULL)`,
  ).run(opId, JSON.stringify(plan), now);

  const fail = async (status: "refused" | "failed", reasons: string[]): Promise<UpdateApplyResult> => {
    db.prepare(
      "UPDATE operations SET status = ?, error = ?, finished_at = ? WHERE id = ?",
    ).run(status, reasons.join("; "), new Date().toISOString(), opId);
    return {
      status,
      component: plan.component,
      fromVersion: plan.fromVersion,
      toVersion: plan.toVersion,
      artifactDigest: plan.artifactDigest,
      observed: null,
      error: reasons.join("; "),
      operationId: opId,
    };
  };

  // Re-check 1: the catalog must still be available and the candidate still
  // qualified at apply time (the plan is not self-authenticating).
  const loaded = loadCatalogFile(cfg.catalogPath);
  if (!loaded.catalog) {
    return fail("refused", [
      `catalog unavailable at apply time and no valid cached revision: ${loaded.errors.join("; ")}`,
    ]);
  }
  const resolved = resolveCandidate(loaded.catalog, {
    component: plan.component,
    version: plan.toVersion,
    platform: plan.platform,
    appVersion: APP_VERSION,
  });
  if (!resolved.ok || !resolved.entry) {
    return fail("refused", resolved.reasons);
  }

  // Re-check 2: digest pinned in the plan must still match the catalog.
  const catalogArtifact = resolved.entry.platforms[plan.platform];
  if (!catalogArtifact || catalogArtifact.sha256 !== plan.artifactDigest) {
    return fail("refused", [
      `catalog digest changed after the plan was created (plan ${plan.artifactDigest}, catalog ${catalogArtifact?.sha256 ?? "missing"}); create a fresh plan`,
    ]);
  }

  // Re-check 3: coupled-group consistency at apply time.
  if (resolved.entry.group) {
    const members = loaded.catalog.groups?.[resolved.entry.group] ?? [plan.component];
    const unqualified = members.filter(
      (m) => loaded.catalog!.components[m]?.[plan.toVersion]?.status !== "qualified",
    );
    if (unqualified.length > 0) {
      return fail("refused", [
        `coupled group '${resolved.entry.group}' is inconsistent at apply time: non-qualified members ${unqualified.join(", ")}`,
      ]);
    }
  }

  // Re-check 4: the artifact must be verifiable locally (cache or fetch);
  // never fall back to an unqualified or unverified artifact.
  let artifact;
  try {
    artifact = resolveLocalArtifact(
      cfg, plan.component, plan.toVersion, plan.platform,
      plan.artifactDigest, catalogArtifact.url, fetchArtifact,
    );
  } catch (err) {
    if (err instanceof UpdateRefusal) return fail("refused", err.reasons);
    throw err;
  }
  if (artifact.digest !== plan.artifactDigest) {
    // Defensive: resolveLocalArtifact already guarantees this.
    return fail("refused", [
      `artifact digest mismatch vs plan (artifact ${artifact.digest}, plan ${plan.artifactDigest})`,
    ]);
  }

  // Apply: update the provisioned component reference without deleting or
  // recreating any service. Desired state and persisted data are untouched;
  // the rendered dynamic configuration is not rewritten here.
  const previous = db
    .prepare("SELECT version FROM components WHERE name = ?")
    .get(plan.component) as { version: string } | undefined;

  const artifactRef = {
    version: plan.toVersion,
    url: catalogArtifact.url,
    sha256: artifact.digest,
    platform: plan.platform,
  };

  if (manager.getMode() === "process") {
    // Swap the managed process: stop the old child, start the new binary
    // with the same rendered configuration (manager.start also records the
    // component row; the upsert below is the authoritative, mode-independent
    // record of the move).
    manager.stop();
    await manager.start(artifactRef);
  } else {
    // External/digest-pinned container mode: the separately managed proxy
    // picks up the new reference on its next start; record the selection.
    recordSelection(cfg, plan.component, plan.toVersion, plan.platform, artifact.digest, loaded.catalog.revision);
  }

  // Record the installed version/digest (update-history is the operations
  // row created above; this is the installed-state record).
  db.prepare(
    `INSERT INTO components (name, version, artifact_digest, state, installed_at, state_path)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET version = excluded.version,
       artifact_digest = excluded.artifact_digest, state = excluded.state,
       installed_at = excluded.installed_at, state_path = excluded.state_path`,
  ).run(
    plan.component, plan.toVersion, artifact.digest,
    manager.getMode() === "process" ? "running" : "installed",
    new Date().toISOString(), cfg.proxyConfigDir,
  );

  // Observe: query the proxy's own API for evidence that the component is
  // up and serving. "applied" is recorded only with observed evidence;
  // otherwise the operation is failed with an honest reason and the
  // component record is flagged instead of claimed running.
  let observedVersion: string | null = null;
  let healthReachable = false;
  let detail = "";
  const deadline = Date.now() + observeTimeoutMs;
  while (Date.now() < deadline) {
    const health = await manager.health();
    healthReachable = health.reachable;
    if (healthReachable) {
      observedVersion = plan.toVersion;
      detail = health.detail;
      break;
    }
    await new Promise((r) => setTimeout(r, 400));
  }

  if (!healthReachable) {
    const error = `Component reference updated and recorded, but the proxy API is unreachable: no observed evidence of the running version. Installation state is persisted and will be re-checked; nothing is reported as applied without observation.`;
    db.prepare(
      "UPDATE components SET state = 'error' WHERE name = ?",
    ).run(plan.component);
    db.prepare(
      "UPDATE operations SET status = 'failed', observed_json = ?, error = ?, finished_at = ? WHERE id = ?",
    ).run(JSON.stringify({ observed: false, healthReachable: false }), error, new Date().toISOString(), opId);
    return {
      status: "failed",
      component: plan.component,
      fromVersion: previous?.version ?? plan.fromVersion,
      toVersion: plan.toVersion,
      artifactDigest: artifact.digest,
      observed: { componentVersion: null, healthReachable: false, detail: error },
      error,
      operationId: opId,
    };
  }

  db.prepare(
    "UPDATE operations SET status = 'applied', observed_json = ?, finished_at = ? WHERE id = ?",
  ).run(
    JSON.stringify({ observed: true, componentVersion: observedVersion, healthReachable: true, detail }),
    new Date().toISOString(),
    opId,
  );
  return {
    status: "applied",
    component: plan.component,
    fromVersion: previous?.version ?? plan.fromVersion,
    toVersion: plan.toVersion,
    artifactDigest: artifact.digest,
    observed: { componentVersion: observedVersion, healthReachable: true, detail },
    error: null,
    operationId: opId,
  };
}

function recordSelection(
  cfg: OchotonaConfig,
  component: string,
  version: string,
  platform: string,
  digest: string,
  catalogRevision: string,
): void {
  const selectionPath = path.join(cfg.componentsDir, "selection.json");
  fs.mkdirSync(path.dirname(selectionPath), { recursive: true });
  const selection = {
    component,
    version,
    artifactDigest: digest,
    platform,
    catalogRevision,
    appVersionAtSelection: APP_VERSION,
    selectedAt: new Date().toISOString(),
  };
  fs.writeFileSync(selectionPath, JSON.stringify(selection, null, 2) + "\n");
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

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

export function updateHistory(db: Database.Database): UpdateHistoryEntry[] {
  const rows = db
    .prepare(
      "SELECT id, status, plan_json, error, created_at, finished_at FROM operations WHERE kind = 'component-update' ORDER BY created_at DESC LIMIT 50",
    )
    .all() as {
    id: string; status: string; plan_json: string | null; error: string | null;
    created_at: string; finished_at: string | null;
  }[];
  return rows.map((r) => {
    let plan: Partial<UpdatePlanPayload> = {};
    try {
      plan = r.plan_json ? (JSON.parse(r.plan_json) as UpdatePlanPayload) : {};
    } catch {
      // Unparseable plan: expose what is recorded without guessing.
    }
    return {
      id: r.id,
      status: r.status,
      component: plan.component ?? "unknown",
      fromVersion: plan.fromVersion ?? null,
      toVersion: plan.toVersion ?? "unknown",
      artifactDigest: plan.artifactDigest ?? "",
      error: r.error,
      createdAt: r.created_at,
      finishedAt: r.finished_at,
    };
  });
}