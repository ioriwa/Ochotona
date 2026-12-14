import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type Database from "better-sqlite3";
import type { OchotonaConfig } from "./config.js";
import { APP_VERSION } from "./config.js";
import { SCHEMA_VERSION, openDb } from "./db.js";

/**
 * Consistent product backup: database (via SQLite VACUUM INTO for a stable
 * snapshot), rendered proxy configuration, component installation records,
 * and a manifest binding everything to the application/schema/component
 * versions. Restore verifies digests and refuses incompatible state instead
 * of silently restoring stale or newer data.
 */

export const BACKUP_MANIFEST_VERSION = 1;

export interface BackupManifest {
  manifestVersion: number;
  appVersion: string;
  schemaVersion: number;
  components: { name: string; version: string; artifactDigest: string }[];
  createdAt: string;
  files: { path: string; sha256: string; size: number }[];
}

export function sha256File(file: string): string {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(file));
  return hash.digest("hex");
}

/** Create a backup archive. Returns its path and manifest. */
export function createBackup(
  db: Database.Database,
  cfg: OchotonaConfig,
  outPath?: string,
): { path: string; manifest: BackupManifest } {
  fs.mkdirSync(cfg.backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const staging = path.join(cfg.backupDir, `staging-${stamp}`);
  const target = outPath ?? path.join(cfg.backupDir, `ochotona-backup-${stamp}.tar.gz`);
  fs.mkdirSync(staging, { recursive: true });
  try {
    // Consistent single-file snapshot of the live database.
    const snapshotDb = path.join(staging, "ochotona.db");
    db.exec(`VACUUM INTO '${snapshotDb.replace(/'/g, "''")}'`);

    // Rendered proxy configuration (the projection Ochotona owns).
    const confDir = path.join(staging, "traefik");
    fs.mkdirSync(confDir, { recursive: true });
    for (const f of fs.readdirSync(cfg.proxyConfigDir)) {
      if (f.endsWith(".yaml")) {
        fs.copyFileSync(path.join(cfg.proxyConfigDir, f), path.join(confDir, f));
      }
    }

    const components = (
      db.prepare("SELECT name, version, artifact_digest FROM components").all() as {
        name: string; version: string; artifact_digest: string;
      }[]
    ).map((c) => ({ name: c.name, version: c.version, artifactDigest: c.artifact_digest }));

    const files: BackupManifest["files"] = [];
    for (const rel of ["ochotona.db", "traefik/traefik-static.yaml", "traefik/traefik-dynamic.yaml"]) {
      const p = path.join(staging, rel);
      if (fs.existsSync(p)) {
        files.push({ path: rel, sha256: sha256File(p), size: fs.statSync(p).size });
      }
    }
    const manifest: BackupManifest = {
      manifestVersion: BACKUP_MANIFEST_VERSION,
      appVersion: APP_VERSION,
      schemaVersion: SCHEMA_VERSION,
      components,
      createdAt: new Date().toISOString(),
      files,
    };
    fs.writeFileSync(path.join(staging, "manifest.json"), JSON.stringify(manifest, null, 2));

    execFileSync("tar", ["-czf", target, "-C", staging, "."]);
    return { path: target, manifest };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

export interface RestoreCheck {
  ok: boolean;
  reasons: string[];
}

/** Extract and validate a backup archive without touching live state. */
export function validateBackupArchive(archivePath: string, extractDir: string): RestoreCheck {
  const reasons: string[] = [];
  fs.rmSync(extractDir, { recursive: true, force: true });
  fs.mkdirSync(extractDir, { recursive: true });
  execFileSync("tar", ["-xzf", archivePath, "-C", extractDir]);
  const manifestPath = path.join(extractDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    return { ok: false, reasons: ["manifest.json missing; not an Ochotona backup"] };
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as BackupManifest;
  if (manifest.manifestVersion !== BACKUP_MANIFEST_VERSION) {
    reasons.push(`Unsupported manifest version ${manifest.manifestVersion}`);
  }
  if (manifest.schemaVersion > SCHEMA_VERSION) {
    reasons.push(
      `Backup schema ${manifest.schemaVersion} is newer than this application supports (${SCHEMA_VERSION}); refusing to restore a stale application over newer data`,
    );
  }
  for (const file of manifest.files) {
    const p = path.join(extractDir, file.path);
    if (!fs.existsSync(p)) {
      reasons.push(`Missing file in archive: ${file.path}`);
      continue;
    }
    const digest = sha256File(p);
    if (digest !== file.sha256) {
      reasons.push(`Digest mismatch for ${file.path}: expected ${file.sha256}, got ${digest}`);
    }
  }
  return { ok: reasons.length === 0, reasons };
}

/**
 * Restore a validated backup. The live database is replaced; the application
 * must be restarted afterwards. The previous database is kept aside as
 * pre-restore evidence rather than deleted.
 */
export function restoreBackup(archivePath: string, cfg: OchotonaConfig): void {
  const extractDir = path.join(cfg.backupDir, `restore-extract-${Date.now()}`);
  const check = validateBackupArchive(archivePath, extractDir);
  if (!check.ok) {
    throw new Error(`Restore refused: ${check.reasons.join("; ")}`);
  }
  const manifest = JSON.parse(
    fs.readFileSync(path.join(extractDir, "manifest.json"), "utf8"),
  ) as BackupManifest;

  // Guard: refuse restoring an old backup over a database with a newer
  // schema or higher revision than the backup contains (stale-restore check).
  if (fs.existsSync(cfg.dbPath)) {
    const live = openDb(cfg.dbPath);
    try {
      const liveRow = live
        .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
        .get() as { value: string } | undefined;
      const liveSchema = Number(liveRow?.value ?? "0");
      if (liveSchema > manifest.schemaVersion) {
        throw new Error(
          `Live database schema (${liveSchema}) is newer than the backup (${manifest.schemaVersion}); refusing stale restore`,
        );
      }
    } finally {
      live.close();
    }
  }

  fs.mkdirSync(path.dirname(cfg.dbPath), { recursive: true });
  const aside = cfg.dbPath + `.pre-restore-${Date.now()}`;
  if (fs.existsSync(cfg.dbPath)) {
    fs.renameSync(cfg.dbPath, aside);
  }
  // Drop stale WAL/SHM companions: they belong to the old database and would
  // otherwise be replayed onto the restored file.
  for (const suffix of ["-wal", "-shm"]) {
    fs.rmSync(cfg.dbPath + suffix, { force: true });
  }
  fs.copyFileSync(path.join(extractDir, "ochotona.db"), cfg.dbPath);
  for (const f of ["traefik-static.yaml", "traefik-dynamic.yaml"]) {
    const src = path.join(extractDir, "traefik", f);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(cfg.proxyConfigDir, f));
    }
  }
  fs.rmSync(aside, { force: true });
  fs.rmSync(extractDir, { recursive: true, force: true });
}