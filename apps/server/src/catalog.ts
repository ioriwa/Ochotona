import fs from "node:fs";

/**
 * Compatibility catalog: independently versioned metadata that lets compatible
 * original component updates become installable without a new Ochotona
 * application release.
 *
 * The runtime consumes catalog revisions, verifies exact artifact digests,
 * checks its supported contract and dependency groups, and applies the
 * selected update policy. Catalog publishing/signing infrastructure and
 * automatic live updates are out of scope for this prototype; catalog content
 * here is committed repository metadata, not a production service.
 */

export const CATALOG_SCHEMA_VERSION = 1;

const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const SHA256_RE = /^[a-f0-9]{64}$/;

export interface CatalogPlatformArtifact {
  url: string;
  sha256: string;
}

export interface CatalogVersionEntry {
  /** qualified | withheld | candidate */
  status: "qualified" | "withheld" | "candidate";
  /** Reference to the qualification record (relative path). */
  qualification?: string;
  platforms: Record<string, CatalogPlatformArtifact>;
  /** Coupled-component group; all members must be updated as a tested set. */
  group?: string;
  constraints?: {
    minAppVersion?: string;
    maxAppVersion?: string;
    notes?: string;
  };
  withheldReason?: string;
}

export interface CatalogFile {
  catalogVersion: number;
  /** Independently versioned catalog revision identifier. */
  revision: string;
  generatedAt?: string;
  components: Record<string, Record<string, CatalogVersionEntry>>;
  groups?: Record<string, string[]>;
}

export interface ValidateResult {
  ok: boolean;
  errors: string[];
}

/**
 * Permitted download origins per component. The allowlist lives in
 * application code, not in the catalog: a tampered catalog that could also
 * rewrite its own allowlist would provide no tamper resistance. The
 * allowlist pins the download origin only; digest checks verify content.
 * The checksum URL derived for the upstream double check must satisfy the
 * same allowlist (see artifactChecksumUrl).
 */
export const COMPONENT_URL_ALLOWLIST: Record<
  string,
  { hostname: string; pathPrefix?: string }[]
> = {
  traefik: [
    { hostname: "github.com", pathPrefix: "/traefik/traefik/releases/download/" },
  ],
};

/**
 * Strict ASCII hostname charset for raw URL text: dot-separated labels of
 * letters, digits and interior hyphens. Applied to the raw authority text
 * BEFORE any URL parser sees it, because WHATWG URL parsing and curl
 * diverge on edge-case host text (tab/newline removal, control characters,
 * percent-encoding, IDNA mapping). A host that only passes because the
 * parser silently normalized it is not a host curl would fetch.
 */
const RAW_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i;

export function isAllowedArtifactUrl(component: string, url: string): boolean {
  const rules = COMPONENT_URL_ALLOWLIST[component];
  if (!rules) return false;
  // Pre-parser divergence guard on the raw text (see RAW_HOSTNAME_RE).
  const authorityMatch = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(url);
  if (!authorityMatch) return false;
  const authority = authorityMatch[1];
  // Userinfo is never legitimate for artifact downloads and is a classic
  // parser-divergence vector; reject before any parser sees it.
  if (authority.includes("@")) return false;
  // Port pinning (review-3 finding R3-4): artifact downloads are https-only,
  // so the only acceptable explicit port is the https default, written
  // literally as "443". Any other explicit port (including :0, :8443, padded
  // variants like :0443, or an empty port) is refused on the raw text, before
  // a parser could normalize it. Previously any port was stripped, so
  // https://github.com:8443/... passed the allowlist and only failed later
  // at fetch time.
  const colon = authority.indexOf(":");
  const rawHostname = colon >= 0 ? authority.slice(0, colon) : authority;
  if (colon >= 0 && authority.slice(colon + 1) !== "443") return false;
  if (!RAW_HOSTNAME_RE.test(rawHostname)) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  return rules.some(
    (r) =>
      parsed.hostname === r.hostname &&
      (!r.pathPrefix || parsed.pathname.startsWith(r.pathPrefix)),
  );
}

/**
 * Derive the upstream published-checksums URL for an artifact URL and
 * refuse anything that is not itself an allowlisted origin. Returns null
 * when derivation fails or the result is outside the allowlist.
 */
export function artifactChecksumUrl(component: string, artifactUrl: string): string | null {
  if (!isAllowedArtifactUrl(component, artifactUrl)) return null;
  // Traefik publishes traefik_vX.Y.Z_checksums.txt beside its assets.
  const checksumsUrl = artifactUrl.replace(/_linux_amd64\.tar\.gz$/, "_checksums.txt");
  if (checksumsUrl === artifactUrl) return null;
  if (!isAllowedArtifactUrl(component, checksumsUrl)) return null;
  return checksumsUrl;
}

export function validateCatalog(json: unknown): ValidateResult {
  const errors: string[] = [];
  if (typeof json !== "object" || json === null) {
    return { ok: false, errors: ["catalog must be a JSON object"] };
  }
  const c = json as Record<string, unknown>;
  if (c.catalogVersion !== CATALOG_SCHEMA_VERSION) {
    errors.push(`unsupported catalogVersion ${String(c.catalogVersion)}`);
  }
  if (typeof c.revision !== "string" || c.revision.length === 0) {
    errors.push("catalog revision must be a non-empty string");
  }
  if (typeof c.components !== "object" || c.components === null) {
    errors.push("components must be an object");
    return { ok: false, errors };
  }
  for (const [component, versions] of Object.entries(c.components as Record<string, unknown>)) {
    if (typeof versions !== "object" || versions === null) {
      errors.push(`${component}: versions must be an object`);
      continue;
    }
    for (const [version, entryRaw] of Object.entries(versions as Record<string, unknown>)) {
      if (!SEMVER_RE.test(version)) {
        errors.push(`${component}/${version}: version must be x.y.z`);
      }
      const entry = entryRaw as Record<string, unknown>;
      if (!["qualified", "withheld", "candidate"].includes(String(entry.status))) {
        errors.push(`${component}/${version}: invalid status`);
      }
      const platforms = entry.platforms as Record<string, unknown> | undefined;
      if (typeof platforms !== "object" || platforms === null || Object.keys(platforms).length === 0) {
        errors.push(`${component}/${version}: platforms must contain at least one artifact`);
        continue;
      }
      for (const [platform, art] of Object.entries(platforms)) {
        const a = art as Record<string, unknown>;
        if (typeof a.url !== "string" || !a.url.startsWith("https://")) {
          errors.push(`${component}/${version}/${platform}: url must be https`);
        } else if (
          COMPONENT_URL_ALLOWLIST[component] &&
          !isAllowedArtifactUrl(component, a.url)
        ) {
          errors.push(
            `${component}/${version}/${platform}: url must be downloaded from an allowlisted upstream origin (${COMPONENT_URL_ALLOWLIST[component].map((r) => r.hostname + (r.pathPrefix ?? "")).join(", ")})`,
          );
        }
        if (typeof a.sha256 !== "string" || !SHA256_RE.test(a.sha256)) {
          errors.push(`${component}/${version}/${platform}: sha256 must be 64 hex chars`);
        }
      }
      if (entry.status === "withheld" && (typeof entry.withheldReason !== "string" || !entry.withheldReason)) {
        errors.push(`${component}/${version}: withheld entries require a withheldReason`);
      }
      if (entry.status === "qualified" && typeof entry.qualification !== "string") {
        errors.push(`${component}/${version}: qualified entries require a qualification record reference`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

export interface ResolveRequest {
  component: string;
  version: string;
  platform: string;
  /** Current Ochotona application version. */
  appVersion: string;
}

export interface ResolveResult {
  ok: boolean;
  reasons: string[];
  entry?: CatalogVersionEntry;
}

/**
 * Decide whether a candidate may be installed under the current application.
 * Withheld, unqualified, missing-platform, or constraint-violating candidates
 * are refused with explicit reasons; the working installation is unaffected.
 */
export function resolveCandidate(catalog: CatalogFile, req: ResolveRequest): ResolveResult {
  const reasons: string[] = [];
  const versions = catalog.components[req.component];
  if (!versions) {
    return { ok: false, reasons: [`component '${req.component}' not in catalog`] };
  }
  const entry = versions[req.version];
  if (!entry) {
    return { ok: false, reasons: [`version ${req.version} not in catalog for ${req.component}`] };
  }
  if (entry.status === "withheld") {
    reasons.push(`candidate is withheld: ${entry.withheldReason ?? "no reason recorded"}`);
  }
  if (entry.status !== "qualified") {
    reasons.push(`candidate status is '${entry.status}', only 'qualified' candidates are installable`);
  }
  const artifact = entry.platforms[req.platform];
  if (!artifact) {
    reasons.push(`no artifact for platform '${req.platform}'`);
  }
  const constraints = entry.constraints ?? {};
  if (constraints.minAppVersion && compareSemver(req.appVersion, constraints.minAppVersion) < 0) {
    reasons.push(`application ${req.appVersion} is below required ${constraints.minAppVersion}`);
  }
  if (constraints.maxAppVersion && compareSemver(req.appVersion, constraints.maxAppVersion) > 0) {
    reasons.push(`application ${req.appVersion} exceeds supported ${constraints.maxAppVersion}`);
  }
  return { ok: reasons.length === 0, reasons, entry };
}

/** Minimal semver comparison for x.y.z strings. */
export function compareSemver(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

export function loadCatalogFile(file: string): { catalog: CatalogFile | null; errors: string[]; fromCache: boolean } {
  const primary = file;
  const cache = file.replace(/\.json$/, ".cache.json");
  try {
    const json = JSON.parse(fs.readFileSync(primary, "utf8"));
    const result = validateCatalog(json);
    if (!result.ok) {
      // An invalid catalog must never break the running installation; fall
      // back to the last known-good cached revision if present.
      if (fs.existsSync(cache)) {
        const cached = JSON.parse(fs.readFileSync(cache, "utf8"));
        const cachedCheck = validateCatalog(cached);
        if (cachedCheck.ok) {
          return { catalog: cached as CatalogFile, errors: result.errors, fromCache: true };
        }
      }
      return { catalog: null, errors: result.errors, fromCache: false };
    }
    // Refresh the cache with the validated revision.
    fs.writeFileSync(cache, JSON.stringify(json));
    return { catalog: json as CatalogFile, errors: [], fromCache: false };
  } catch (err) {
    if (fs.existsSync(cache)) {
      try {
        const cached = JSON.parse(fs.readFileSync(cache, "utf8"));
        const cachedCheck = validateCatalog(cached);
        if (cachedCheck.ok) {
          return { catalog: cached as CatalogFile, errors: [(err as Error).message], fromCache: true };
        }
      } catch {
        // fall through
      }
    }
    return { catalog: null, errors: [(err as Error).message], fromCache: false };
  }
}

