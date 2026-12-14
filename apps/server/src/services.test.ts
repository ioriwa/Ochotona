import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { openDb } from "./db.js";
import {
  createService,
  deleteService,
  listServices,
  updateService,
  validateSpec,
  ValidationError,
  markApplied,
} from "./services.js";

function freshDb() {
  return openDb(":memory:");
}

const validSpec = {
  name: "docs",
  upstream: { host: "10.0.0.5", port: 3000, protocol: "http" as const },
  reachability: "local" as const,
};

describe("validateSpec", () => {
  it("accepts a valid local spec", () => {
    expect(validateSpec(validSpec)).toMatchObject(validSpec);
  });

  it("defaults reachability to local and protocol to http", () => {
    const spec = validateSpec({ name: "x", upstream: { host: "h", port: 80 } });
    expect(spec.reachability).toBe("local");
    expect(spec.upstream.protocol).toBe("http");
  });

  it("refuses unsupported reachability explicitly", () => {
    expect(() =>
      validateSpec({ ...validSpec, reachability: "public" }),
    ).toThrow(ValidationError);
    expect(() =>
      validateSpec({ ...validSpec, reachability: "remote" }),
    ).toThrow(/not supported/);
  });

  it("rejects invalid names", () => {
    for (const name of ["Docs", "do_cs", "-lead", "trail-", "a b", "x".repeat(64), ""]) {
      expect(() => validateSpec({ ...validSpec, name })).toThrow(ValidationError);
    }
  });

  it("rejects invalid ports and hosts", () => {
    expect(() => validateSpec({ ...validSpec, upstream: { host: "h", port: 0 } })).toThrow();
    expect(() => validateSpec({ ...validSpec, upstream: { host: "h", port: 70000 } })).toThrow();
    expect(() => validateSpec({ ...validSpec, upstream: { host: "h", port: 1.5 } })).toThrow();
    expect(() => validateSpec({ ...validSpec, upstream: { host: "http://x", port: 80 } })).toThrow();
    expect(() => validateSpec({ ...validSpec, upstream: { host: "", port: 80 } })).toThrow();
  });

  it("rejects userinfo in the upstream host (@)", () => {
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "user@10.0.0.5", port: 80 } }),
    ).toThrow(ValidationError);
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "user:pw@10.0.0.5", port: 80 } }),
    ).toThrow(/userinfo|bare hostname/);
  });

  it("rejects an embedded port in the upstream host (colon)", () => {
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "10.0.0.5:8080", port: 80 } }),
    ).toThrow(ValidationError);
  });

  it("rejects a query in the upstream host (?)", () => {
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "10.0.0.5?next=//evil.example", port: 80 } }),
    ).toThrow(ValidationError);
  });

  it("rejects a fragment in the upstream host (#)", () => {
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "10.0.0.5#fragment", port: 80 } }),
    ).toThrow(ValidationError);
  });

  it("rejects a backslash in the upstream host", () => {
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "10.0.0.5\\evil", port: 80 } }),
    ).toThrow(ValidationError);
  });

  it("rejects percent-encoding in the upstream host (%)", () => {
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "10.0.0.5%2f", port: 80 } }),
    ).toThrow(ValidationError);
  });

  it("rejects a NUL byte in the upstream host", () => {
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "10.0.0.5\u0000", port: 80 } }),
    ).toThrow(ValidationError);
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "do\u0000cs\u0000.internal", port: 80 } }),
    ).toThrow(/printable ASCII/);
  });

  it("rejects zero-width characters in the upstream host", () => {
    // U+200B zero-width space embedded in an otherwise valid host.
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "ap\u200bps.internal", port: 80 } }),
    ).toThrow(ValidationError);
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "\u200b10.0.0.5", port: 80 } }),
    ).toThrow(/printable ASCII/);
  });

  it("rejects non-ASCII hosts", () => {
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "b\u00fccher.internal", port: 80 } }),
    ).toThrow(ValidationError);
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "\u30c9\u30c3\u30af.internal", port: 80 } }),
    ).toThrow(/printable ASCII/);
  });

  it("rejects underscores in the upstream host", () => {
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "my_app.internal", port: 80 } }),
    ).toThrow(ValidationError);
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "my_app.internal", port: 80 } }),
    ).toThrow(/no underscores|ASCII labels/);
  });

  it("rejects empty labels in the upstream host", () => {
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "10.0..5", port: 80 } }),
    ).toThrow(ValidationError);
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "trailing-dot.internal.", port: 80 } }),
    ).toThrow(ValidationError);
  });

  it("rejects leading or trailing hyphens per label", () => {
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "-lead.internal", port: 80 } }),
    ).toThrow(ValidationError);
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "trail-.internal", port: 80 } }),
    ).toThrow(ValidationError);
  });

  it("rejects hostnames longer than 253 characters in total", () => {
    // Four 63-character labels plus three dots = 255 characters.
    const long = Array.from({ length: 4 }, () => "a".repeat(63)).join(".");
    expect(long.length).toBe(255);
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: long, port: 80 } }),
    ).toThrow(/253-character/);
  });

  it("accepts a hostname of exactly 253 characters", () => {
    // 63 + 1 + 63 + 1 + 63 + 1 + 61 = 253 characters, all labels <= 63.
    const host = ["a".repeat(63), "b".repeat(63), "c".repeat(63), "d".repeat(61)].join(".");
    expect(host.length).toBe(253);
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host, port: 80 } }),
    ).not.toThrow();
  });

  it("rejects per-label lengths above 63 characters", () => {
    const host = `${"a".repeat(64)}.internal`;
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host, port: 80 } }),
    ).toThrow(/63-character/);
  });

  it("rejects dotted-quad-looking hosts with octets above 255", () => {
    // Review-3 info R3-5: 999.999.999.999 passes the label charset but is
    // not a valid IPv4 address; it is refused instead of accepted as a
    // hostname, because nothing can resolve it and parsers diverge on it.
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "999.999.999.999", port: 80 } }),
    ).toThrow(/octet above 255/);
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "256.1.1.1", port: 80 } }),
    ).toThrow(/octet above 255/);
    // Valid dotted quads remain accepted.
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "255.255.255.255", port: 80 } }),
    ).not.toThrow();
  });

  it("rejects dotted-quad-looking hosts with leading-zero octets (R5-4)", () => {
    // Review-5 R5-4: 010.1.1.1-style hosts are ambiguous (octal vs decimal
    // depending on the parser); fail-closed, they are refused instead of
    // interpreted. Decimal equivalents and hostnames remain accepted.
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "010.1.1.1", port: 80 } }),
    ).toThrow(/leading-zero octet/);
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "192.168.001.1", port: 80 } }),
    ).toThrow(/leading-zero octet/);
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "0.0.0.0", port: 80 } }),
    ).not.toThrow();
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "10.1.1.1", port: 80 } }),
    ).not.toThrow();
  });

  it("rejects unknown upstream protocols", () => {
    expect(() =>
      validateSpec({ ...validSpec, upstream: { host: "h", port: 80, protocol: "ftp" } }),
    ).toThrow();
  });
});

describe("service store", () => {
  let db: Database.Database;
  beforeEach(() => {
    db = freshDb();
  });

  it("creates, lists, updates, and soft-deletes", () => {
    const a = createService(db, validSpec);
    expect(a.status).toBe("draft");
    expect(a.desiredRevision).toBe(1);
    expect(listServices(db)).toHaveLength(1);

    const updated = updateService(db, a.id, {
      ...validSpec,
      upstream: { host: "10.0.0.6", port: 4000, protocol: "http" },
    });
    expect(updated.desiredRevision).toBe(2);
    expect(updated.status).toBe("draft");

    const deleted = deleteService(db, a.id);
    expect(deleted.deleted).toBe(true);
    expect(listServices(db)).toHaveLength(0);
    // Soft delete keeps the record for audit/bookkeeping.
    expect(listServices(db, true)).toHaveLength(1);
  });

  it("refuses duplicate names", () => {
    createService(db, validSpec);
    expect(() => createService(db, validSpec)).toThrow(/already exists/);
  });

  it("allows recreating a soft-deleted service name", () => {
    const first = createService(db, validSpec);
    deleteService(db, first.id);
    // The deleted row is kept for audit, but the name is free again.
    const second = createService(db, {
      ...validSpec,
      upstream: { host: "10.0.0.9", port: 5000, protocol: "http" },
    });
    expect(second.id).not.toBe(first.id);
    expect(listServices(db)).toHaveLength(1);
    expect(listServices(db, true)).toHaveLength(2);
    // And the name is taken again while the new row is active.
    expect(() => createService(db, validSpec)).toThrow(/already exists/);
  });

  it("migrates a v1 database and then allows name recreation", () => {
    // Simulate a database written by schema version 1 (UNIQUE on name over
    // all rows, including soft-deleted ones).
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ochotona-mig-"));
    const dbPath = path.join(dir, "ochotona.db");
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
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
      INSERT INTO meta (key, value) VALUES ('schema_version', '1');
      INSERT INTO services (id, name, upstream_host, upstream_port, upstream_protocol,
        reachability, desired_revision, applied_revision, status, last_error, deleted,
        created_at, updated_at)
      VALUES ('old-id', 'docs', '10.0.0.5', 3000, 'http', 'local', 1, 1, 'applied', NULL, 1,
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    `);
    legacy.close();

    const migrated = openDb(dbPath);
    try {
      // The soft-deleted v1 row survives the migration.
      const all = listServices(migrated, true);
      expect(all).toHaveLength(1);
      expect(all[0].id).toBe("old-id");
      // Recreating the same name now succeeds instead of hitting the old
      // UNIQUE constraint.
      const recreated = createService(migrated, validSpec);
      expect(recreated.id).not.toBe("old-id");
      expect(listServices(migrated)).toHaveLength(1);
    } finally {
      migrated.close();
    }
  });

  it("tracks applied revisions independently", () => {
    const a = createService(db, validSpec);
    expect(a.appliedRevision).toBeNull();
    markApplied(db, a.id, 1);
    const applied = listServices(db)[0];
    expect(applied.status).toBe("applied");
    expect(applied.appliedRevision).toBe(1);
    markApplied(db, a.id, 2, "boom");
    const errored = listServices(db)[0];
    expect(errored.status).toBe("error");
    expect(errored.lastError).toBe("boom");
    expect(errored.appliedRevision).toBe(1);
  });
});