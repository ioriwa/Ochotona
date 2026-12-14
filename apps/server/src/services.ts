import crypto from "node:crypto";
import type Database from "better-sqlite3";
import type { Service, ServiceSpec } from "./types.js";
import { currentRevision, nextRevision } from "./db.js";

const NAME_RE = /^[a-z0-9](-?[a-z0-9])*$/;

// Single DNS label: ASCII letters, digits and interior hyphens only.
// Underscores, empty labels and leading/trailing hyphens are rejected.
const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;

export class ValidationError extends Error {}

export function validateSpec(spec: unknown): ServiceSpec {
  if (typeof spec !== "object" || spec === null) {
    throw new ValidationError("Service spec must be an object");
  }
  const s = spec as Record<string, unknown>;
  const name = s.name;
  if (typeof name !== "string" || !NAME_RE.test(name) || name.length > 63) {
    throw new ValidationError(
      "name must be a DNS label: lowercase letters, digits, optional hyphens between alphanumerics, max 63 chars",
    );
  }
  const upstream = s.upstream as Record<string, unknown> | undefined;
  if (typeof upstream !== "object" || upstream === null) {
    throw new ValidationError("upstream must be an object");
  }
  const host = upstream.host;
  if (typeof host !== "string" || host.length === 0 || /\s/.test(host)) {
    throw new ValidationError("upstream.host must be a non-empty hostname or IP address without spaces");
  }
  // The host is interpolated into the rendered backend URL; anything that
  // could change its meaning (scheme separator, userinfo, port, query,
  // fragment, path, percent-encoding, IPv6 colons) is rejected rather than
  // parsed. Use a dedicated upstream entry per service instead.
  if (/[/?#@\\%:]/.test(host)) {
    throw new ValidationError(
      "upstream.host must be a bare hostname or IPv4 address: characters / ? # @ \\ % and embedded colons are not allowed (no scheme, userinfo, port, query or fragment)",
    );
  }
  // Explicitly refuse control characters (incl. NUL), format/zero-width
  // characters and anything non-ASCII. These can survive string handling
  // and diverge between parsers (WHATWG URL vs curl) or terminal output.
  if (/[^\x21-\x7e]/.test(host)) {
    throw new ValidationError(
      "upstream.host must consist of printable ASCII characters only (control characters, zero-width characters and non-ASCII text are not allowed)",
    );
  }
  // Strict hostname charset: dot-separated labels of ASCII letters, digits
  // and interior hyphens; no empty labels, no leading/trailing hyphens per
  // label, no underscores.
  if (!host.split(".").every((label) => HOST_LABEL_RE.test(label))) {
    throw new ValidationError(
      "upstream.host must be dot-separated ASCII labels of letters, digits and interior hyphens: no empty labels, no leading or trailing hyphen per label, no underscores",
    );
  }
  // Length limits (review-3 info R3-5): RFC 1035/1123 name limits — total
  // name <= 253 characters, each label <= 63 characters.
  if (host.length > 253) {
    throw new ValidationError(
      `upstream.host exceeds the 253-character total hostname limit (got ${host.length})`,
    );
  }
  for (const label of host.split(".")) {
    if (label.length > 63) {
      throw new ValidationError(
        `upstream.host label '${label.slice(0, 16)}…' exceeds the 63-character per-label limit`,
      );
    }
  }
  // Dotted-quad-looking hosts must be valid IPv4: reject octets above 255
  // (e.g. 999.999.999.999) instead of accepting them as "hostnames". Such
  // text is never a resolvable name and only creates parser divergence
  // between whatever resolves it and the rendered backend URL.
  // Leading-zero octets (e.g. 010.1.1.1) are rejected as well
  // (review-5 R5-4): parsers disagree on whether they are octal or decimal,
  // so the text is ambiguous by construction. Consistent with the
  // fail-closed choice above, ambiguity is refused, not interpreted.
  const labels = host.split(".");
  if (labels.length === 4 && labels.every((l) => /^\d+$/.test(l))) {
    for (const octet of labels) {
      if (Number(octet) > 255) {
        throw new ValidationError(
          `upstream.host '${host}' looks like an IPv4 address but contains an octet above 255`,
        );
      }
      if (octet.length > 1 && octet.startsWith("0")) {
        throw new ValidationError(
          `upstream.host '${host}' looks like an IPv4 address but has a leading-zero octet '${octet}'; octal-style notation is ambiguous between parsers — use decimal (e.g. 10.1.1.1) or a hostname`,
        );
      }
    }
  }
  const port = upstream.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ValidationError("upstream.port must be an integer between 1 and 65535");
  }
  const protocol = upstream.protocol ?? "http";
  if (protocol !== "http" && protocol !== "https") {
    throw new ValidationError("upstream.protocol must be 'http' or 'https'");
  }
  const reachability = s.reachability ?? "local";
  if (reachability !== "local") {
    // Explicit refusal of protections this slice cannot enforce.
    throw new ValidationError(
      `reachability '${String(reachability)}' is not supported by this installation. Only 'local' is enforced; Ochotona refuses requested reachability it cannot guarantee instead of silently dropping it.`,
    );
  }
  return {
    name,
    upstream: { host, port, protocol },
    reachability: "local",
  };
}

interface ServiceRow {
  id: string;
  name: string;
  upstream_host: string;
  upstream_port: number;
  upstream_protocol: string;
  reachability: string;
  desired_revision: number;
  applied_revision: number | null;
  status: string;
  last_error: string | null;
  deleted: number;
  revoked: number;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
}

function rowToService(row: ServiceRow): Service {
  return {
    id: row.id,
    spec: {
      name: row.name,
      upstream: {
        host: row.upstream_host,
        port: row.upstream_port,
        protocol: row.upstream_protocol as ServiceSpec["upstream"]["protocol"],
      },
      reachability: row.reachability as ServiceSpec["reachability"],
    },
    desiredRevision: row.desired_revision,
    appliedRevision: row.applied_revision,
    status: row.status as Service["status"],
    lastError: row.last_error,
    deleted: row.deleted === 1,
    revoked: row.revoked === 1,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listServices(db: Database.Database, includeDeleted = false): Service[] {
  const rows = db
    .prepare(
      `SELECT * FROM services ${includeDeleted ? "" : "WHERE deleted = 0"} ORDER BY name`,
    )
    .all() as ServiceRow[];
  return rows.map(rowToService);
}

export function getService(db: Database.Database, id: string): Service | null {
  const row = db.prepare("SELECT * FROM services WHERE id = ?").get(id) as
    | ServiceRow
    | undefined;
  return row ? rowToService(row) : null;
}

export function createService(db: Database.Database, spec: ServiceSpec): Service {
  const existing = db
    .prepare("SELECT id FROM services WHERE name = ? AND deleted = 0")
    .get(spec.name);
  if (existing) {
    throw new ValidationError(`A service named '${spec.name}' already exists`);
  }
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const rev = nextRevision(db);
  db.prepare(
    `INSERT INTO services (id, name, upstream_host, upstream_port, upstream_protocol,
      reachability, desired_revision, applied_revision, status, last_error, deleted,
      created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'draft', NULL, 0, ?, ?)`,
  ).run(id, spec.name, spec.upstream.host, spec.upstream.port, spec.upstream.protocol, spec.reachability, rev, now, now);
  return getService(db, id)!;
}

export function updateService(
  db: Database.Database,
  id: string,
  spec: ServiceSpec,
): Service {
  const existing = getService(db, id);
  if (!existing) throw new ValidationError(`Service ${id} not found`);
  const nameTaken = db
    .prepare("SELECT id FROM services WHERE name = ? AND deleted = 0 AND id != ?")
    .get(spec.name, id);
  if (nameTaken) {
    throw new ValidationError(`A service named '${spec.name}' already exists`);
  }
  const rev = nextRevision(db);
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE services SET name = ?, upstream_host = ?, upstream_port = ?,
      upstream_protocol = ?, reachability = ?, desired_revision = ?, status = 'draft',
      updated_at = ? WHERE id = ?`,
  ).run(spec.name, spec.upstream.host, spec.upstream.port, spec.upstream.protocol, spec.reachability, rev, now, id);
  return getService(db, id)!;
}

/** Soft-delete: the record is kept for audit and durable deletion bookkeeping. */
export function deleteService(db: Database.Database, id: string): Service {
  const existing = getService(db, id);
  if (!existing) throw new ValidationError(`Service ${id} not found`);
  const rev = nextRevision(db);
  const now = new Date().toISOString();
  db.prepare(
    "UPDATE services SET deleted = 1, desired_revision = ?, status = 'draft', updated_at = ? WHERE id = ?",
  ).run(rev, now, id);
  return getService(db, id)!;
}

/** Mark a service's desired revision as observed applied. */
export function markApplied(
  db: Database.Database,
  id: string,
  revision: number,
  failed?: string,
): void {
  const now = new Date().toISOString();
  if (failed) {
    db.prepare(
      "UPDATE services SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?",
    ).run(failed, now, id);
  } else {
    db.prepare(
      "UPDATE services SET status = 'applied', applied_revision = ?, last_error = NULL, updated_at = ? WHERE id = ?",
    ).run(revision, now, id);
  }
}

export function markPending(db: Database.Database, ids: string[]): void {
  const now = new Date().toISOString();
  const stmt = db.prepare(
    "UPDATE services SET status = 'pending', updated_at = ? WHERE id = ?",
  );
  for (const id of ids) stmt.run(now, id);
}

/** Mark a service emergency-revoked at the given desired revision. */
export function markRevoked(
  db: Database.Database,
  id: string,
  revision: number,
): void {
  const now = new Date().toISOString();
  db.prepare(
    "UPDATE services SET revoked = 1, revoked_at = ?, desired_revision = ?, status = 'revoked', updated_at = ? WHERE id = ?",
  ).run(now, revision, now, id);
}

/** Clear the revoked marker (recovery). Bumps the desired revision so the
 *  re-exposure shows up as an explicit, access-expanding plan change. */
export function clearRevoked(
  db: Database.Database,
  id: string,
  revision: number,
): void {
  const now = new Date().toISOString();
  db.prepare(
    "UPDATE services SET revoked = 0, revoked_at = NULL, desired_revision = ?, status = 'draft', updated_at = ? WHERE id = ?",
  ).run(revision, now, id);
}