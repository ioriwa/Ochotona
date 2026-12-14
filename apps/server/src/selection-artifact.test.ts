import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { loadSelection } from "./selection.js";
import { ensureArtifact, sha256File } from "./traefik.js";

describe("loadSelection", () => {
  it("returns null without a selection file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-sel-"));
    expect(loadSelection(dir)).toBeNull();
  });

  it("loads a well-formed selection", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-sel-"));
    fs.writeFileSync(path.join(dir, "selection.json"), JSON.stringify({
      component: "traefik",
      version: "3.8.2",
      artifactDigest: "a".repeat(64),
      url: "https://example.invalid/x.tar.gz",
      platform: "linux_amd64",
    }));
    expect(loadSelection(dir)).toEqual({
      version: "3.8.2",
      url: "https://example.invalid/x.tar.gz",
      sha256: "a".repeat(64),
      platform: "linux_amd64",
    });
  });

  it("ignores selections for other components or malformed files", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-sel-"));
    fs.writeFileSync(path.join(dir, "selection.json"), JSON.stringify({
      component: "other", version: "1.0.0", artifactDigest: "a".repeat(64),
      url: "https://x.invalid/y", platform: "linux_amd64",
    }));
    expect(loadSelection(dir)).toBeNull();
    fs.writeFileSync(path.join(dir, "selection.json"), "{ not json");
    expect(loadSelection(dir)).toBeNull();
  });
});

describe("ensureArtifact verification", () => {
  // Build a fake "artifact" tarball locally and exercise the verification
  // logic without network access (curl supports file:// URLs).
  function makeTarball(dir: string, content: string): { file: string; sha256: string } {
    const work = path.join(dir, "pack");
    fs.mkdirSync(work, { recursive: true });
    fs.writeFileSync(path.join(work, "traefik"), content);
    const file = path.join(dir, "artifact.tar.gz");
    execFileSync("tar", ["-czf", file, "-C", work, "traefik"]);
    return { file, sha256: sha256File(file) };
  }

  it("installs and verifies an artifact matching the recorded digest", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-art-"));
    const { file, sha256 } = makeTarball(dir, "#!/bin/sh\necho fake\n");
    const cfg = { componentsDir: path.join(dir, "components") };
    const result = ensureArtifact(cfg, {
      version: "1.2.3", url: `file://${file}`, sha256, platform: "linux_amd64",
    });
    expect(result.digest).toBe(sha256);
    expect(fs.existsSync(result.binaryPath)).toBe(true);
    // Second call is served from the verified cache.
    const again = ensureArtifact(cfg, {
      version: "1.2.3", url: `file://${file}`, sha256, platform: "linux_amd64",
    });
    expect(again.binaryPath).toBe(result.binaryPath);
  });

  it("refuses an artifact whose digest does not match", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-art-"));
    const { file } = makeTarball(dir, "#!/bin/sh\necho fake\n");
    const cfg = { componentsDir: path.join(dir, "components") };
    expect(() =>
      ensureArtifact(cfg, {
        version: "1.2.3", url: `file://${file}`, sha256: "b".repeat(64), platform: "linux_amd64",
      }),
    ).toThrow(/Digest mismatch/);
    // The rejected tarball must not be left behind as a usable artifact.
    expect(fs.readdirSync(path.join(dir, "components", "traefik")).filter((f) => f.endsWith(".tar.gz"))).toHaveLength(0);
  });

  it("refuses to reuse a cached binary with a changed digest", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-art-"));
    const { file, sha256 } = makeTarball(dir, "#!/bin/sh\necho fake\n");
    const cfg = { componentsDir: path.join(dir, "components") };
    ensureArtifact(cfg, { version: "1.2.3", url: `file://${file}`, sha256, platform: "linux_amd64" });
    expect(() =>
      ensureArtifact(cfg, {
        version: "1.2.3", url: `file://${file}`, sha256: "c".repeat(64), platform: "linux_amd64",
      }),
    ).toThrow(/does not match catalog digest/);
  });
});