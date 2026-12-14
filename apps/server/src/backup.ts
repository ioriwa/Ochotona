import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type Database from "better-sqlite3";
import type { OchotonaConfig } from "./config.js";
import { APP_VERSION } from "./config.js";
import { SCHEMA_VERSION, openDb } from "./db.js";
import { compareSemver } from "./catalog.js";

/**
 * Consistent product backup: database (via SQLite VACUUM INTO for a stable
 * snapshot), rendered proxy configuration, the on-disk component selection,
 * component installation records, and a manifest binding everything to the
 * application/schema/component versions. The VACUUM INTO snapshot contains
 * the full database — services, operations (including component-update
 * history) and component records — so a backup is sufficient to reason about
 * what was installed and applied at backup time.
 *
 * Restore verifies digests and refuses incompatible state instead of
 * silently restoring stale or newer data. It does not move installed
 * component binaries: restoring an older backup over a newer installation
 * is allowed but reports the version mismatch explicitly (see
 * RestoreReport.warnings). No automatic rollback across migrations is
 * performed or claimed.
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

    // On-disk component selection (digest-pinned selection recorded by the
    // update tooling / external-mode apply). Without it a restore could not
    // reproduce which component version the application would start.
    const selectionSrc = path.join(cfg.componentsDir, "selection.json");
    if (fs.existsSync(selectionSrc)) {
      fs.mkdirSync(path.join(staging, "components"), { recursive: true });
      fs.copyFileSync(selectionSrc, path.join(staging, "components", "selection.json"));
    }

    const components = (
      db.prepare("SELECT name, version, artifact_digest FROM components").all() as {
        name: string; version: string; artifact_digest: string;
      }[]
    ).map((c) => ({ name: c.name, version: c.version, artifactDigest: c.artifact_digest }));

    const files: BackupManifest["files"] = [];
    for (const rel of [
      "ochotona.db",
      "traefik/traefik-static.yaml",
      "traefik/traefik-dynamic.yaml",
      "components/selection.json",
    ]) {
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

export interface RestoreReport {
  /**
   * Explicit, honest reports about differences between the backup and the
   * live installation (e.g. a component updated after the backup was taken).
   * Empty when the restore matches the installed state.
   */
  warnings: string[];
}

/**
 * Restore a validated backup. The live database is replaced; the application
 * must be restarted afterwards. Installed component binaries and the verified
 * artifact cache are NOT part of a backup and are not changed by a restore:
 * restoring a pre-update backup therefore does not roll the component back,
 * and the version mismatch is reported explicitly instead of being papered
 * over. No automatic rollback across migrations is claimed or tested here.
 */
export function restoreBackup(
  archivePath: string,
  cfg: OchotonaConfig,
): RestoreReport {
  const extractDir = path.join(cfg.backupDir, `restore-extract-${Date.now()}`);
  const check = validateBackupArchive(archivePath, extractDir);
  if (!check.ok) {
    throw new Error(`Restore refused: ${check.reasons.join("; ")}`);
  }
  const manifest = JSON.parse(
    fs.readFileSync(path.join(extractDir, "manifest.json"), "utf8"),
  ) as BackupManifest;

  const warnings: string[] = [];
  if (
    fs.existsSync(path.join(cfg.componentsDir, "selection.json")) &&
    !fs.existsSync(path.join(extractDir, "components", "selection.json"))
  ) {
    warnings.push(
      "This backup does not record a component selection; the on-disk selection is left unchanged and may not match the restored database.",
    );
  }
  // Guard: refuse restoring an old backup over a database with a newer
  // schema (stale-restore check), and report component version mismatches
  // between the live installation and the backup explicitly.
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
      const liveComponents = live
        .prepare("SELECT name, version, artifact_digest FROM components")
        .all() as { name: string; version: string; artifact_digest: string }[];
      for (const lc of liveComponents) {
        const bc = manifest.components.find((c) => c.name === lc.name);
        if (!bc) {
          warnings.push(
            `Installed component '${lc.name}' ${lc.version} is not recorded in this backup; ` +
              `restoring will not remove or downgrade it.`,
          );
          continue;
        }
        const cmp = compareSemver(lc.version, bc.version);
        if (cmp !== 0) {
          const direction = cmp > 0 ? "newer than" : "older than";
          warnings.push(
            `Version mismatch: installed component '${lc.name}' is ${lc.version}, ${direction} ` +
              `the backup's ${bc.version}. Restoring this backup does NOT roll the installed component ` +
              `back or forward: backups contain configuration and records, not component binaries, and ` +
              `no automatic rollback across migrations is performed or claimed. The restored database ` +
              `records the backup's component state; the installation on disk stays as it is until you ` +
              `explicitly act on it (re-select the intended version through the update flow).`,
          );
        } else if (lc.artifact_digest !== bc.artifactDigest) {
          warnings.push(
            `Digest mismatch for component '${lc.name}' at version ${lc.version}: ` +
              `installed ${lc.artifact_digest}, backup records ${bc.artifactDigest}.`,
          );
        }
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
  // Restore the on-disk component selection together with the database, so
  // the application starts with the component version the backup recorded.
  const selectionSrc = path.join(extractDir, "components", "selection.json");
  if (fs.existsSync(selectionSrc)) {
    fs.mkdirSync(cfg.componentsDir, { recursive: true });
    fs.copyFileSync(selectionSrc, path.join(cfg.componentsDir, "selection.json"));
  }
  fs.rmSync(aside, { force: true });
  fs.rmSync(extractDir, { recursive: true, force: true });
  return { warnings };
}