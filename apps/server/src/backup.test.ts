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

  function insertComponentRecord(
    db: Database.Database,
    version: string,
    digest = "a".repeat(64),
    state = "running",
  ): void {
    db.prepare(
      `INSERT INTO components (name, version, artifact_digest, state, installed_at, state_path)
       VALUES ('traefik', ?, ?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET version = excluded.version,
         artifact_digest = excluded.artifact_digest, state = excluded.state,
         installed_at = excluded.installed_at, state_path = excluded.state_path`,
    ).run(version, digest, state, new Date().toISOString(), "/tmp");
  }

  function insertUpdateOperation(db: Database.Database, from: string | null, to: string): string {
    const id = `op-${Math.random().toString(36).slice(2)}`;
    const plan = { kind: "component-update", component: "traefik", fromVersion: from, toVersion: to };
    db.prepare(
      `INSERT INTO operations (id, kind, status, plan_json, observed_json, error, created_at, finished_at)
       VALUES (?, 'component-update', 'applied', ?, NULL, NULL, ?, ?)`,
    ).run(id, JSON.stringify(plan), new Date().toISOString(), new Date().toISOString());
    return id;
  }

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

  it("backup captures component records, update history and selection for version reasoning", () => {
    insertComponentRecord(ctx.db, "3.8.2", "b".repeat(64));
    insertUpdateOperation(ctx.db, "3.8.1", "3.8.2");
    fs.mkdirSync(ctx.cfg.componentsDir, { recursive: true });
    const selection = { component: "traefik", version: "3.8.2", artifactDigest: "b".repeat(64), platform: "linux_amd64" };
    fs.writeFileSync(path.join(ctx.cfg.componentsDir, "selection.json"), JSON.stringify(selection));

    const backup = createBackup(ctx.db, ctx.cfg);
    expect(backup.manifest.components).toEqual([
      { name: "traefik", version: "3.8.2", artifactDigest: "b".repeat(64) },
    ]);
    expect(backup.manifest.files.map((f) => f.path)).toContain("components/selection.json");

    // The snapshot itself must contain the update-history/operations rows and
    // the component record, not only the manifest summary.
    const extract = path.join(ctx.dir, "extract-check");
    fs.mkdirSync(extract, { recursive: true });
    execFileSync("tar", ["-xzf", backup.path, "-C", extract]);
    const snap = new Database(path.join(extract, "ochotona.db"));
    const ops = snap.prepare("SELECT id, kind, status, plan_json FROM operations WHERE kind = 'component-update'").all() as { id: string; status: string; plan_json: string }[];
    expect(ops).toHaveLength(1);
    expect(JSON.parse(ops[0].plan_json).toVersion).toBe("3.8.2");
    const comp = snap.prepare("SELECT version, artifact_digest FROM components WHERE name = 'traefik'").get() as { version: string; artifact_digest: string };
    expect(comp.version).toBe("3.8.2");
    expect(comp.artifact_digest).toBe("b".repeat(64));
    snap.close();
  });

  it("restore after an applied update reports the version mismatch explicitly", () => {
    // Pre-update state: traefik 3.8.2 installed and recorded in a backup.
    insertComponentRecord(ctx.db, "3.8.2", "a".repeat(64));
    const svc = createService(ctx.db, {
      name: "docs",
      upstream: { host: "10.0.0.5", port: 3000, protocol: "http" },
      reachability: "local",
    });
    markApplied(ctx.db, svc.id, 1);
    const backup = createBackup(ctx.db, ctx.cfg);

    // Simulated update (process-mode record only): the installed component
    // moves to a newer version after the backup was taken.
    insertComponentRecord(ctx.db, "3.9.0", "c".repeat(64));
    insertUpdateOperation(ctx.db, "3.8.2", "3.9.0");

    const report = restoreBackup(backup.path, ctx.cfg);
    expect(report.warnings.join(" ")).toMatch(/Version mismatch/);
    expect(report.warnings.join(" ")).toMatch(/installed component 'traefik' is 3\.9\.0, newer than the backup's 3\.8\.2/);
    expect(report.warnings.join(" ")).toMatch(/does NOT roll the installed component/);
    // Honesty: no claim of automatic rollback across migrations.
    expect(report.warnings.join(" ")).toMatch(/no automatic rollback across migrations is performed or claimed/);

    // The restored database records the backup's component state; the
    // mismatch was reported, not silently reconciled.
    const db2 = openDb(ctx.cfg.dbPath);
    const comp = db2.prepare("SELECT version FROM components WHERE name = 'traefik'").get() as { version: string };
    expect(comp.version).toBe("3.8.2");
    // The post-backup update-history row is gone with the pre-update DB, as
    // expected for any restore; the mismatch report is what makes this honest.
    const ops = db2.prepare("SELECT COUNT(*) AS n FROM operations WHERE kind = 'component-update'").get() as { n: number };
    expect(ops.n).toBe(0);
    db2.close();
  });

  it("restore over a matching installation reports no warnings", () => {
    insertComponentRecord(ctx.db, "3.8.2", "a".repeat(64));
    const backup = createBackup(ctx.db, ctx.cfg);
    const report = restoreBackup(backup.path, ctx.cfg);
    expect(report.warnings).toHaveLength(0);
  });

  it("restore warns about a digest mismatch at the same version and unknown components", () => {
    insertComponentRecord(ctx.db, "3.8.2", "a".repeat(64));
    const backup = createBackup(ctx.db, ctx.cfg);
    // Same version, different digest; plus a component absent from backup.
    insertComponentRecord(ctx.db, "3.8.2", "d".repeat(64));
    ctx.db.prepare(
      `INSERT INTO components (name, version, artifact_digest, state, installed_at, state_path)
       VALUES ('kowari', '1.0.0', ?, 'installed', ?, NULL)`,
    ).run("e".repeat(64), new Date().toISOString());
    const report = restoreBackup(backup.path, ctx.cfg);
    const text = report.warnings.join(" ");
    expect(text).toMatch(/Digest mismatch for component 'traefik' at version 3\.8\.2/);
    expect(text).toMatch(/Installed component 'kowari' 1\.0\.0 is not recorded in this backup/);
  });

  it("backup restores the recorded selection and restores state identically", () => {
    const svc = createService(ctx.db, {
      name: "docs",
      upstream: { host: "10.0.0.5", port: 3000, protocol: "http" },
      reachability: "local",
    });
    markApplied(ctx.db, svc.id, 1);
    insertComponentRecord(ctx.db, "3.8.2", "a".repeat(64));
    fs.mkdirSync(ctx.cfg.componentsDir, { recursive: true });
    const selection = { component: "traefik", version: "3.8.2", artifactDigest: "a".repeat(64), platform: "linux_amd64" };
    fs.writeFileSync(path.join(ctx.cfg.componentsDir, "selection.json"), JSON.stringify(selection));
    const before = listServices(ctx.db);

    const backup = createBackup(ctx.db, ctx.cfg);
    ctx.db.close();
    // Simulate data loss, then restore: state must come back identical.
    fs.rmSync(ctx.cfg.dbPath);
    for (const s of ["-wal", "-shm"]) fs.rmSync(ctx.cfg.dbPath + s, { force: true });
    fs.rmSync(path.join(ctx.cfg.componentsDir, "selection.json"));
    const report = restoreBackup(backup.path, ctx.cfg);
    expect(report.warnings).toHaveLength(0);

    const db2 = openDb(ctx.cfg.dbPath);
    expect(listServices(db2)).toEqual(before);
    db2.close();
    expect(JSON.parse(fs.readFileSync(path.join(ctx.cfg.componentsDir, "selection.json"), "utf8"))).toEqual(selection);
  });

  it("backup without a selection warns when a live selection exists", () => {
    const backup = createBackup(ctx.db, ctx.cfg); // no selection recorded
    fs.mkdirSync(ctx.cfg.componentsDir, { recursive: true });
    fs.writeFileSync(
      path.join(ctx.cfg.componentsDir, "selection.json"),
      JSON.stringify({ component: "traefik", version: "3.9.0" }),
    );
    const report = restoreBackup(backup.path, ctx.cfg);
    expect(report.warnings.join(" ")).toMatch(/does not record a component selection/);
    expect(backup.manifest.files.map((f) => f.path)).not.toContain("components/selection.json");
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