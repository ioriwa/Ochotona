import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "yaml";
import { writeStaticConfig } from "./traefik.js";
import type { OchotonaConfig } from "./config.js";

/**
 * The rendered Traefik static configuration must reflect the configured
 * binds honestly in every mode: loopback by default, and the explicitly
 * opted-in non-loopback address when configured. The bind value is a
 * listening address only; exposure still depends on port publishing.
 */

function makeCfg(overrides: Partial<OchotonaConfig>): OchotonaConfig {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-static-"));
  const cfg: OchotonaConfig = {
    allowNonLocalBinds: false,
    stateDir: dir,
    dbPath: path.join(dir, "ochotona.db"),
    proxyConfigDir: path.join(dir, "traefik"),
    componentsDir: path.join(dir, "components"),
    backupDir: path.join(dir, "backups"),
    catalogPath: path.join(dir, "catalog.json"),
    proxyBind: "127.0.0.1",
    proxyPort: 8080,
    uiBind: "127.0.0.1",
    uiPort: 8317,
    proxyApiBind: "127.0.0.1",
    proxyApiPort: 9317,
    ...overrides,
  };
  fs.mkdirSync(cfg.proxyConfigDir, { recursive: true });
  return cfg;
}

describe("rendered static proxy configuration", () => {
  it("default (local-only) mode binds loopback entrypoints", () => {
    const cfg = makeCfg({});
    const file = writeStaticConfig(cfg);
    const parsed = parse(fs.readFileSync(file, "utf8")) as {
      entryPoints: { web: { address: string }; traefik: { address: string } };
    };
    expect(parsed.entryPoints.web.address).toBe("127.0.0.1:8080");
    expect(parsed.entryPoints.traefik.address).toBe("127.0.0.1:9317");
  });

  it("explicit non-local mode renders the opted-in bind address unchanged", () => {
    const cfg = makeCfg({
      allowNonLocalBinds: true,
      proxyBind: "0.0.0.0",
      // Container-mode style: the internal API is observed by hostname.
      proxyApiBind: "traefik",
    });
    const file = writeStaticConfig(cfg);
    const parsed = parse(fs.readFileSync(file, "utf8")) as {
      entryPoints: { web: { address: string }; traefik: { address: string } };
    };
    expect(parsed.entryPoints.web.address).toBe("0.0.0.0:8080");
    expect(parsed.entryPoints.traefik.address).toBe("traefik:9317");
  });

  it("keeps the file provider and disables the dashboard in both modes", () => {
    for (const overrides of [
      {},
      { allowNonLocalBinds: true, proxyBind: "0.0.0.0" },
    ]) {
      const cfg = makeCfg(overrides);
      const parsed = parse(fs.readFileSync(writeStaticConfig(cfg), "utf8")) as {
        api: { dashboard: boolean; insecure: boolean };
        providers: { file: { filename: string; watch: boolean } };
      };
      expect(parsed.api.dashboard).toBe(false);
      expect(parsed.api.insecure).toBe(true);
      expect(parsed.providers.file.filename).toBe(
        path.join(cfg.proxyConfigDir, "traefik-dynamic.yaml"),
      );
      expect(parsed.providers.file.watch).toBe(true);
    }
  });
});