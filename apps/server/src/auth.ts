import crypto from "node:crypto";
import { scryptSync, timingSafeEqual, randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { getMeta, setMeta } from "./db.js";

/**
 * Local administrator authentication.
 *
 * A single local admin account protects the UI/API. The recovery path is the
 * local password itself; no external identity provider is required. Sessions
 * are in-memory (a restart logs everyone out, which is fail-closed).
 */

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const SESSION_COOKIE = "ochotona_session";

interface Session {
  token: string;
  expiresAt: number;
}

export class AuthManager {
  private sessions = new Map<string, Session>();

  constructor(private db: Database.Database) {}

  isSetupComplete(): boolean {
    return getMeta(this.db, "admin_password_hash") !== null;
  }

  setupAdmin(password: string): void {
    if (this.isSetupComplete()) {
      throw new Error("Admin account already configured");
    }
    if (password.length < 10) {
      throw new Error("Password must be at least 10 characters");
    }
    setMeta(this.db, "admin_password_hash", hashPassword(password));
  }

  login(password: string): string | null {
    const stored = getMeta(this.db, "admin_password_hash");
    if (!stored || !verifyPassword(password, stored)) return null;
    const token = randomBytes(32).toString("base64url");
    this.sessions.set(token, { token, expiresAt: Date.now() + SESSION_TTL_MS });
    return token;
  }

  logout(token: string): void {
    this.sessions.delete(token);
  }

  isAuthenticated(token: string | undefined): boolean {
    if (!token) return false;
    const session = this.sessions.get(token);
    if (!session) return false;
    if (Date.now() > session.expiresAt) {
      this.sessions.delete(token);
      return false;
    }
    return true;
  }

  /** Exposed for tests: wipe sessions (e.g. after password change). */
  clearSessions(): void {
    this.sessions.clear();
  }
}

export { SESSION_COOKIE };

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [algo, salt, hash] = stored.split(":");
  if (algo !== "scrypt" || !salt || !hash) return false;
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}