import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

/** Schema version of the persistence layer. Bump with a migration below. */
export const SCHEMA_VERSION = 1;

export function openDb(dbPath: string): Database.Database {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}

const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE services (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        upstream_host TEXT NOT NULL,
        upstream_port INTEGER NOT NULL,
        upstream_protocol TEXT NOT NULL,
        reachability TEXT NOT NULL,
        desired_revision INTEGER NOT NULL,
        applied_revision INTEGER,
        status TEXT NOT NULL,
        last_error TEXT,
        deleted INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE operations (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        plan_json TEXT,
        observed_json TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        finished_at TEXT
      );

      CREATE TABLE components (
        name TEXT PRIMARY KEY,
        version TEXT NOT NULL,
        artifact_digest TEXT NOT NULL,
        state TEXT NOT NULL,
        installed_at TEXT NOT NULL,
        state_path TEXT
      );

      CREATE TABLE confirm_tokens (
        token TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        used INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX idx_services_status ON services(status);
    `,
  },
];

export function migrate(db: Database.Database): void {
  const metaTable = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'")
    .get();
  const current = metaTable
    ? (db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
        | { value: string }
        | undefined)?.value ?? null
    : null;
  const currentVersion = current === null ? 0 : Number(current);
  if (currentVersion > SCHEMA_VERSION) {
    throw new Error(
      `Database schema version ${currentVersion} is newer than this application supports (${SCHEMA_VERSION}). Refusing to run; restore a matching backup or upgrade the application.`,
    );
  }
  for (const migration of MIGRATIONS) {
    if (migration.version > currentVersion) {
      db.exec(migration.sql);
      db.prepare(
        "INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?)",
      ).run(String(migration.version));
    }
  }
}

export function getMeta(db: Database.Database, key: string): string | null {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

export function setMeta(db: Database.Database, key: string, value: string): void {
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(
    key,
    value,
  );
}

/** Current global desired-state revision (monotonic across all services). */
export function currentRevision(db: Database.Database): number {
  return Number(getMeta(db, "desired_revision") ?? "0");
}

export function nextRevision(db: Database.Database): number {
  const next = currentRevision(db) + 1;
  setMeta(db, "desired_revision", String(next));
  return next;
}