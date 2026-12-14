import { describe, it, expect, beforeEach } from "vitest";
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