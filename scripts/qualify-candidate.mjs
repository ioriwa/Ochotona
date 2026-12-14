#!/usr/bin/env node
/**
 * Candidate qualification for a managed component version.
 *
 * Automated qualification steps:
 *   1. validate the catalog revision containing the candidate
 *   2. download the exact artifact referenced by catalog metadata, only from
 *      an allowlisted upstream origin (host allowlist enforced in catalog
 *      validation and re-checked here)
 *   3. verify its SHA-256 against the catalog AND against the upstream
 *      release's published checksums. Both digest sources protect against
 *      content corruption; the origin allowlist is what stops a tampered
 *      catalog that points artifact and checksum URLs at attacker hosts —
 *      such a catalog fails validation instead of passing both checks.
 *   4. run the binary's own version check
 *   5. run a configuration-load smoke test with the real binary
 *   6. write a qualification record and mark the entry qualified, or mark it
 *      withheld with an actionable reason
 *
 * This prototype does not publish catalogs, sign metadata, or install
 * updates; see docs/updates.md and the component-update script for that
 * boundary.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadCatalogFile, validateCatalog, isAllowedArtifactUrl, artifactChecksumUrl } from "../apps/server/dist/catalog.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const catalogPath = path.resolve(arg("catalog", path.join(ROOT, "catalog", "catalog.json")));
const component = arg("component", "traefik");
const version = arg("version", null);
const platform = arg("platform", "linux_amd64");
const cacheDir = path.resolve(arg("cache-dir", path.join(ROOT, "catalog", "cache")));
const workDir = path.resolve(arg("workdir", path.join(cacheDir, "work")));
const appVersion = arg("app-version", "0.1.0");
// Qualification records go to the repository's catalog/qualification by
// default; tests redirect them to a scratch directory so synthetic runs can
// never overwrite committed records.
const recordDir = path.resolve(arg("record-dir", path.join(ROOT, "catalog", "qualification")));

if (!version) {
  console.error("Usage: qualify-candidate.mjs --component traefik --version X.Y.Z [--catalog path]");
  process.exit(2);
}

const record = {
  component,
  version,
  platform,
  appVersionQualifying: appVersion,
  startedAt: new Date().toISOString(),
  checks: [],
  passed: false,
  withheldReason: null,
};

function check(name, fn) {
  try {
    const detail = fn();
    record.checks.push({ name, passed: true, detail: detail ?? "" });
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
    return true;
  } catch (err) {
    record.checks.push({ name, passed: false, detail: err?.message ?? String(err) });
    console.error(`FAIL  ${name} — ${err.message}`);
    return false;
  }
}

function fail(msg) {
  throw new Error(msg);
}

// 1. Catalog validation.
const loaded = loadCatalogFile(catalogPath);
if (!check("catalog revision valid", () => {
  if (!loaded.catalog) fail(loaded.errors.join("; ") || "catalog unavailable");
  return `revision ${loaded.catalog.revision}${loaded.fromCache ? " (from cache)" : ""}`;
})) {
  record.withheldReason = "catalog invalid";
  finish();
}

const entry = loaded.catalog?.components?.[component]?.[version];
if (!check("candidate present in catalog", () => {
  if (!entry) fail(`no entry for ${component}/${version}`);
})) {
  record.withheldReason = "candidate missing from catalog";
  finish();
}

const artifact = entry.platforms?.[platform];
if (!check("artifact metadata present", () => {
  if (!artifact) fail(`no artifact for platform ${platform}`);
})) {
  record.withheldReason = "missing platform artifact";
  finish();
}

if (!check("artifact url uses an allowlisted upstream origin", () => {
  if (!isAllowedArtifactUrl(component, artifact.url)) {
    fail(`${artifact.url} is outside the allowlisted origins for '${component}'`);
  }
  return artifact.url;
})) {
  record.withheldReason = "artifact url outside allowlisted origins";
  finish();
}

// 2. Download exact artifact (cached).
fs.mkdirSync(cacheDir, { recursive: true });
fs.mkdirSync(workDir, { recursive: true });
const tarball = path.join(cacheDir, path.basename(artifact.url));
if (!check("artifact downloaded", () => {
  if (!fs.existsSync(tarball)) {
    execFileSync("curl", ["-sSLf", "-o", tarball + ".part", artifact.url], { stdio: "inherit" });
    fs.renameSync(tarball + ".part", tarball);
  }
  return `${tarball} (${fs.statSync(tarball).size} bytes)`;
})) {
  record.withheldReason = "artifact download failed";
  finish();
}

// 3a. Digest against catalog metadata.
if (!check("sha256 matches catalog metadata", () => {
  const digest = createHash("sha256").update(fs.readFileSync(tarball)).digest("hex");
  if (digest !== artifact.sha256) fail(`catalog ${artifact.sha256}, artifact ${digest}`);
  return digest;
})) {
  record.withheldReason = "digest mismatch vs catalog";
  finish();
}

// 3b. Digest against upstream published checksums (content verification;
// the origin allowlist above keeps both digest sources honest).
if (!check("sha256 matches upstream release checksums", () => {
  const checksumsUrl = artifactChecksumUrl(component, artifact.url);
  if (!checksumsUrl) {
    fail(`no allowlisted upstream checksums URL derivable for ${artifact.url}`);
  }
  const checksumsFile = path.join(cacheDir, path.basename(checksumsUrl));
  if (!fs.existsSync(checksumsFile)) {
    execFileSync("curl", ["-sSLf", "-o", checksumsFile, checksumsUrl], { stdio: "inherit" });
  }
  const content = fs.readFileSync(checksumsFile, "utf8");
  const line = content.split("\n").find((l) => l.includes(path.basename(tarball)));
  if (!line) fail(`no checksum line for ${path.basename(tarball)} in upstream checksums`);
  const upstreamDigest = line.trim().split(/\s+/)[0];
  const digest = createHash("sha256").update(fs.readFileSync(tarball)).digest("hex");
  if (digest !== upstreamDigest) fail(`upstream ${upstreamDigest}, artifact ${digest}`);
  return digest;
})) {
  record.withheldReason = "digest mismatch vs upstream checksums";
  finish();
}

// 4. Extract and run the binary's version check.
const binPath = path.join(workDir, `traefik-${version}`);
if (!check("binary extracted and executes", () => {
  fs.rmSync(path.join(workDir, "traefik"), { force: true });
  execFileSync("tar", ["-xzf", tarball, "-C", workDir, "traefik"]);
  fs.renameSync(path.join(workDir, "traefik"), binPath);
  fs.chmodSync(binPath, 0o755);
  const out = execFileSync(binPath, ["version", "--plain"], { encoding: "utf8" });
  const reported = out.match(/Version:\s+v?([\d.]+)/)?.[1];
  if (reported !== version) fail(`binary reports ${reported}, expected ${version}`);
  return `reports ${reported}`;
})) {
  record.withheldReason = "binary version check failed";
  finish();
}

// 5. Configuration-load smoke test with the real binary.
if (!check("configuration loads without errors", () => {
  const smoke = path.join(workDir, "smoke");
  fs.rmSync(smoke, { recursive: true, force: true });
  fs.mkdirSync(smoke, { recursive: true });
  fs.writeFileSync(path.join(smoke, "dynamic.yaml"), "http:\n  routers: {}\n  services: {}\n");
  fs.writeFileSync(path.join(smoke, "static.yaml"), [
    "entryPoints:", "  web:", '    address: "127.0.0.1:19105"', "api:", "  dashboard: false",
    "providers:", "  file:", `    filename: ${path.join(smoke, "dynamic.yaml")}`,
    "log:", `  filePath: ${path.join(smoke, "traefik.log")}`, "  level: INFO", "",
  ].join("\n"));
  try {
    execFileSync(binPath, ["--configfile", path.join(smoke, "static.yaml")], {
      timeout: 5000, stdio: "ignore",
    });
  } catch (err) {
    // Traefik runs until killed; a timeout kill is the expected outcome.
    if (!(err && (err.code === "ETIMEDOUT" || err.signal === "SIGTERM" || err.killed))) {
      fail(`unexpected exit: ${err.message}`);
    }
  }
  const log = fs.readFileSync(path.join(smoke, "traefik.log"), "utf8");
  if (/"level":"error"/.test(log)) fail("binary logged configuration errors");
  if (!/Configuration loaded|Configuration received|starting handling connection|starting provider/i.test(log)) {
    fail("binary did not confirm configuration load in its log");
  }
  return "no errors, configuration confirmed in log";
})) {
  record.withheldReason = "configuration smoke test failed";
  finish();
}

record.passed = true;
record.finishedAt = new Date().toISOString();
finish();

/**
 * Bump a catalog revision for metadata-only changes. Date-stamped revisions
 * (YYYY-MM-DD.N) advance within the same day and restart at .1 on a new day;
 * any other revision string gets a ".1" suffix. Keeps revisions distinguishable
 * so consumers can tell catalog identities apart after metadata-only changes.
 */
function bumpRevision(rev) {
  const m = /^(\d{4}-\d{2}-\d{2})\.(\d+)$/.exec(rev ?? "");
  const today = new Date().toISOString().slice(0, 10);
  if (m && m[1] === today) return `${today}.${Number(m[2]) + 1}`;
  if (m) return `${today}.1`;
  return `${rev ?? "r0"}.1`;
}

function finish() {
  // Qualified records must not carry a withheldReason field at all; the
  // field is only meaningful for withheld outcomes (review-3 finding R3-3).
  if (record.passed) delete record.withheldReason;
  // Update catalog metadata: qualified or withheld. Read the catalog first:
  // an unknown version has no entry to update, and a qualification record
  // must never be written (or a crash thrown) for a version the catalog
  // does not contain.
  if (!loaded.catalog) {
    // The catalog did not validate and no usable cache exists: there is no
    // trustworthy metadata to update, so nothing is written and nothing is
    // guessed.
    console.error(
      `RESULT: ${component} ${version} WITHHELD (${record.withheldReason ?? "catalog invalid"}; no qualification record written for an unvalidated catalog)`,
    );
    process.exit(1);
  }
  let catalog;
  try {
    catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
  } catch (err) {
    console.error(
      `RESULT: ${component} ${version} WITHHELD (catalog unreadable: ${err.message}; no qualification record written)`,
    );
    process.exit(1);
  }
  const target = catalog.components?.[component]?.[version];
  if (!target) {
    console.error(
      `RESULT: ${component} ${version} WITHHELD (${record.withheldReason ?? "candidate missing from catalog"}; no qualification record written for a version absent from the catalog)`,
    );
    process.exit(1);
  }
  const before = {
    status: target.status,
    qualification: target.qualification,
    withheldReason: target.withheldReason,
  };

  fs.mkdirSync(recordDir, { recursive: true });
  const recordPath = path.join(recordDir, `${component}-${version}.json`);
  fs.writeFileSync(recordPath, JSON.stringify(record, null, 2) + "\n");
  console.log(`\nqualification record: ${path.relative(ROOT, recordPath)}`);

  if (record.passed) {
    target.status = "qualified";
    target.qualification = path.relative(ROOT, recordPath);
  } else {
    target.status = "withheld";
    target.withheldReason = record.withheldReason;
  }
  // Review-4 info (H2): a metadata-only change (qualification outcome) must
  // be visible in the catalog identity. Bump the independently versioned
  // revision and refresh generatedAt whenever the entry actually changed, so
  // consumers can tell revisions apart instead of seeing changed metadata
  // under the same revision string.
  const changed =
    before.status !== target.status ||
    (before.qualification ?? null) !== (target.qualification ?? null) ||
    (before.withheldReason ?? null) !== (target.withheldReason ?? null);
  if (changed) {
    catalog.revision = bumpRevision(catalog.revision);
    catalog.generatedAt = new Date().toISOString();
  }
  fs.writeFileSync(catalogPath, JSON.stringify(catalog, null, 2) + "\n");
  const recheck = validateCatalog(catalog);
  if (!recheck.ok) {
    console.error(`WARNING: updated catalog failed validation: ${recheck.errors.join("; ")}`);
    process.exitCode = 1;
    return;
  }
  console.log(record.passed
    ? `RESULT: ${component} ${version} QUALIFIED`
    : `RESULT: ${component} ${version} WITHHELD (${record.withheldReason})`);
  process.exit(record.passed ? 0 : 1);
}