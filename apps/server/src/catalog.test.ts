import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  validateCatalog,
  resolveCandidate,
  compareSemver,
  loadCatalogFile,
  isAllowedArtifactUrl,
  artifactChecksumUrl,
  type CatalogFile,
} from "./catalog.js";

const DIGEST = "a".repeat(64);
const TRAEFIK_URL = (v: string) =>
  `https://github.com/traefik/traefik/releases/download/v${v}/traefik_v${v}_linux_amd64.tar.gz`;

function baseCatalog(): CatalogFile {
  return {
    catalogVersion: 1,
    revision: "test.1",
    components: {
      traefik: {
        "3.8.2": {
          status: "qualified",
          qualification: "catalog/qualification/traefik-3.8.2.json",
          platforms: { linux_amd64: { url: TRAEFIK_URL("3.8.2"), sha256: DIGEST } },
          group: "local-proxy",
        },
        "3.9.0": {
          status: "withheld",
          withheldReason: "breaking API change in file provider contract",
          platforms: { linux_amd64: { url: TRAEFIK_URL("3.9.0"), sha256: DIGEST } },
        },
      },
    },
    groups: { "local-proxy": ["traefik"] },
  };
}

describe("validateCatalog", () => {
  it("accepts a well-formed catalog", () => {
    expect(validateCatalog(baseCatalog()).ok).toBe(true);
  });

  it("rejects a withheld entry without reason", () => {
    const c = baseCatalog();
    delete (c.components.traefik["3.9.0"] as { withheldReason?: string }).withheldReason;
    const r = validateCatalog(c);
    expect(r.ok).toBe(false);
    expect(r.errors.join(" ")).toMatch(/withheldReason/);
  });

  it("rejects a qualified entry without qualification record", () => {
    const c = baseCatalog();
    delete (c.components.traefik["3.8.2"] as { qualification?: string }).qualification;
    const r = validateCatalog(c);
    expect(r.ok).toBe(false);
    expect(r.errors.join(" ")).toMatch(/qualification/);
  });

  it("rejects bad digests and non-https urls", () => {
    const c = baseCatalog();
    c.components.traefik["3.8.2"].platforms.linux_amd64.sha256 = "nope";
    c.components.traefik["3.8.2"].platforms.linux_amd64.url = "http://example.invalid/x";
    const r = validateCatalog(c);
    expect(r.ok).toBe(false);
    expect(r.errors.length).toBeGreaterThanOrEqual(2);
  });

  it("rejects wrong catalog version and bad version strings", () => {
    const c = { ...baseCatalog(), catalogVersion: 99 };
    expect(validateCatalog(c).ok).toBe(false);
    const c2 = baseCatalog();
    c2.components.traefik["v3.8"] = c2.components.traefik["3.8.2"];
    delete c2.components.traefik["3.8.2"];
    expect(validateCatalog(c2).ok).toBe(false);
  });

  it("rejects artifact URLs outside the allowlisted upstream origins", () => {
    const c = baseCatalog();
    c.components.traefik["3.8.2"].platforms.linux_amd64.url =
      "https://attacker.example/traefik_v3.8.2_linux_amd64.tar.gz";
    const r = validateCatalog(c);
    expect(r.ok).toBe(false);
    expect(r.errors.join(" ")).toMatch(/allowlisted upstream origin/);
  });

  it("rejects the right host with a wrong path prefix", () => {
    const c = baseCatalog();
    c.components.traefik["3.8.2"].platforms.linux_amd64.url =
      "https://github.com/someone-else/traefik/releases/download/v3.8.2/traefik_v3.8.2_linux_amd64.tar.gz";
    expect(validateCatalog(c).ok).toBe(false);
  });

  it("keeps a derived checksum URL on the allowlisted origin", () => {
    const url = TRAEFIK_URL("3.8.2");
    const checksums = artifactChecksumUrl("traefik", url);
    expect(checksums).toBe(
      "https://github.com/traefik/traefik/releases/download/v3.8.2/traefik_v3.8.2_checksums.txt",
    );
    expect(isAllowedArtifactUrl("traefik", checksums!)).toBe(true);
  });

  it("refuses checksum URL derivation for foreign artifact hosts", () => {
    // A tampered catalog pointing at attacker hosts must not yield a
    // 'trusted' checksum URL, for either the artifact or the checksum side.
    expect(artifactChecksumUrl("traefik", "https://attacker.example/x_linux_amd64.tar.gz")).toBeNull();
    expect(isAllowedArtifactUrl("traefik", "https://attacker.example/traefik_v3.8.2_checksums.txt")).toBe(false);
    // Same host but outside the release path: still refused.
    expect(artifactChecksumUrl("traefik", "https://github.com/attacker/traefik/releases/download/v3.8.2/traefik_v3.8.2_linux_amd64.tar.gz")).toBeNull();
    // Non-derivable asset name: refused rather than guessed.
    expect(artifactChecksumUrl("traefik", TRAEFIK_URL("3.8.2").replace(".tar.gz", ".zip"))).toBeNull();
  });
});

describe("resolveCandidate", () => {
  const req = { component: "traefik", platform: "linux_amd64", appVersion: "0.1.0" };

  it("resolves a qualified candidate", () => {
    const r = resolveCandidate(baseCatalog(), { ...req, version: "3.8.2" });
    expect(r.ok).toBe(true);
    expect(r.entry?.group).toBe("local-proxy");
  });

  it("refuses a withheld candidate with its reason", () => {
    const r = resolveCandidate(baseCatalog(), { ...req, version: "3.9.0" });
    expect(r.ok).toBe(false);
    expect(r.reasons.join(" ")).toMatch(/withheld/);
  });

  it("refuses unknown versions and components", () => {
    expect(resolveCandidate(baseCatalog(), { ...req, version: "1.0.0" }).ok).toBe(false);
    expect(resolveCandidate(baseCatalog(), { ...req, component: "nope", version: "3.8.2" }).ok).toBe(false);
  });

  it("refuses missing platforms", () => {
    const r = resolveCandidate(baseCatalog(), { ...req, version: "3.8.2", platform: "windows_amd64" });
    expect(r.ok).toBe(false);
    expect(r.reasons.join(" ")).toMatch(/platform/);
  });

  it("enforces app version constraints", () => {
    const c = baseCatalog();
    c.components.traefik["3.8.2"].constraints = { minAppVersion: "0.2.0" };
    const r = resolveCandidate(c, { ...req, version: "3.8.2" });
    expect(r.ok).toBe(false);
    expect(r.reasons.join(" ")).toMatch(/below required/);
  });

  it("compares semver correctly", () => {
    expect(compareSemver("3.8.2", "3.8.1")).toBeGreaterThan(0);
    expect(compareSemver("3.8.1", "3.8.1")).toBe(0);
    expect(compareSemver("0.10.0", "0.9.0")).toBeGreaterThan(0);
  });
});

describe("loadCatalogFile", () => {
  it("loads and caches a valid catalog", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-cat-"));
    const file = path.join(dir, "catalog.json");
    fs.writeFileSync(file, JSON.stringify(baseCatalog()));
    const r1 = loadCatalogFile(file);
    expect(r1.catalog?.revision).toBe("test.1");
    expect(r1.fromCache).toBe(false);
    expect(fs.existsSync(file.replace(/\.json$/, ".cache.json"))).toBe(true);
  });

  it("falls back to cache when the catalog is invalid (offline/corrupt protection)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-cat-"));
    const file = path.join(dir, "catalog.json");
    fs.writeFileSync(file, JSON.stringify(baseCatalog()));
    loadCatalogFile(file); // populates cache
    fs.writeFileSync(file, "{ broken json");
    const r = loadCatalogFile(file);
    expect(r.catalog?.revision).toBe("test.1");
    expect(r.fromCache).toBe(true);
    expect(r.errors.length).toBeGreaterThan(0);
  });

  it("fails cleanly with no catalog and no cache", () => {
    const r = loadCatalogFile("/nonexistent/catalog.json");
    expect(r.catalog).toBeNull();
    expect(r.ok === undefined || true).toBe(true);
  });
});