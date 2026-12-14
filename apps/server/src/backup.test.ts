import { describe, it, expect, beforeEach } from "vitest";
import { execFileSync } from "node:child_process";
import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBackup, restoreBackup, validateBackupArchive } from "./backup.js";
import { openDb, setMeta, SCHEMA_VERSION } from "./db.js";
import { createService, listServices, markApplied } from "./services.js";
import type { OchotonaConfig } from "./config.js";

function makeCfg(): { cfg: OchotonaConfig; db: Database.Database; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-backup-"));
  const cfg: OchotonaConfig = {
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
  };
  fs.mkdirSync(cfg.proxyConfigDir, { recursive: true });
  fs.writeFileSync(path.join(cfg.proxyConfigDir, "traefik-dynamic.yaml"), "http: {}\n");
  const db = openDb(cfg.dbPath);
  return { cfg, db, dir };
}

describe("backup/restore", () => {
  let ctx: ReturnType<typeof makeCfg>;
  beforeEach(() => {
    ctx = makeCfg();
  });

  it("round-trips services and rendered config", () => {
    const svc = createService(ctx.db, {
      name: "docs",
      upstream: { host: "10.0.0.5", port: 3000, protocol: "http" },
      reachability: "local",
    });
    markApplied(ctx.db, svc.id, 1);
    fs.writeFileSync(
      path.join(ctx.cfg.proxyConfigDir, "traefik-dynamic.yaml"),
      "http:\n  routers:\n    ochotona-docs: {}\n",
    );

    const backup = createBackup(ctx.db, ctx.cfg);
    expect(fs.existsSync(backup.path)).toBe(true);
    expect(backup.manifest.schemaVersion).toBe(SCHEMA_VERSION);
    expect(backup.manifest.files.length).toBeGreaterThanOrEqual(2);
    ctx.db.close();

    // Simulate data loss / fresh state, then restore.
    fs.rmSync(ctx.cfg.dbPath);
    for (const s of ["-wal", "-shm"]) fs.rmSync(ctx.cfg.dbPath + s, { force: true });
    restoreBackup(backup.path, ctx.cfg);
    const db2 = openDb(ctx.cfg.dbPath);
    const services = listServices(db2);
    expect(services).toHaveLength(1);
    expect(services[0].spec.name).toBe("docs");
    expect(services[0].status).toBe("applied");
    db2.close();
  });

  it("refuses an archive with a tampered file", () => {
    createService(ctx.db, {
      name: "docs",
      upstream: { host: "10.0.0.5", port: 3000, protocol: "http" },
      reachability: "local",
    });
    const backup = createBackup(ctx.db, ctx.cfg);
    // Tamper: re-pack with a modified db file.
    const tamperDir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-tamper-"));
    execFileSync("tar", ["-xzf", backup.path, "-C", tamperDir]);
    fs.appendFileSync(path.join(tamperDir, "ochotona.db"), "corruption");
    const tampered = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-out-")), "tampered.tar.gz");
    execFileSync("tar", ["-czf", tampered, "-C", tamperDir, "."]);
    const check = validateBackupArchive(tampered, tamperDir + "-extract");
    expect(check.ok).toBe(false);
    expect(check.reasons.join(" ")).toMatch(/Digest mismatch/);
    expect(() => restoreBackup(tampered, ctx.cfg)).toThrow(/refused/);
  });

  it("refuses a backup from a newer schema version", () => {
    const backup = createBackup(ctx.db, ctx.cfg);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-newer-"));
    execFileSync("tar", ["-xzf", backup.path, "-C", dir]);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    manifest.schemaVersion = SCHEMA_VERSION + 1;
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest));
    const newer = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-out-")), "newer.tar.gz");
    execFileSync("tar", ["-czf", newer, "-C", dir, "."]);
    const check = validateBackupArchive(newer, dir + "-extract");
    expect(check.ok).toBe(false);
    expect(check.reasons.join(" ")).toMatch(/newer/);
  });

  it("refuses restoring over a live database with a newer schema", () => {
    createService(ctx.db, {
      name: "docs",
      upstream: { host: "10.0.0.5", port: 3000, protocol: "http" },
      reachability: "local",
    });
    const backup = createBackup(ctx.db, ctx.cfg);
    // Mutate live db to a newer schema version marker.
    setMeta(ctx.db, "schema_version", String(SCHEMA_VERSION + 1));
    expect(() => restoreBackup(backup.path, ctx.cfg)).toThrow(/newer/);
  });

  it("rejects a non-backup archive", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-bad-"));
    const junk = path.join(dir, "junk.tar.gz");
    fs.writeFileSync(path.join(dir, "random.txt"), "not a backup");
    execFileSync("tar", ["-czf", junk, "-C", dir, "random.txt"]);
    const check = validateBackupArchive(junk, path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-out-")), "extract"));
    expect(check.ok).toBe(false);
    expect(check.reasons.join(" ")).toMatch(/manifest.json missing/);
  });
});