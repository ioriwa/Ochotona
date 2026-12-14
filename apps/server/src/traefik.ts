import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";
import { stringify } from "yaml";
import type { ComponentRecord, ObservedRouter } from "./types.js";
import type { OchotonaConfig } from "./config.js";
import { setMeta } from "./db.js";
import type Database from "better-sqlite3";

/**
 * Managed-component adapter for the original upstream Traefik artifact.
 *
 * Ochotona fetches, verifies (SHA-256 against catalog metadata), configures,
 * and runs the official artifact. It never vendors or forks proxy source.
 * Two run modes are supported:
 *  - "process": download and run the official binary as a managed child process
 *    (used for single-host installs and this repository's verification runs).
 *  - "external": the proxy runs as a separately started container/process
 *    (Compose bundle); Ochotona renders configuration into a shared volume and
 *    observes through the proxy's API.
 */

export interface TraefikArtifact {
  version: string;
  /** Official release asset URL (GitHub release of traefik/traefik). */
  url: string;
  /** SHA-256 of the tarball, from verified catalog metadata. */
  sha256: string;
  platform: string;
}

export function traefikApiBase(cfg: OchotonaConfig): string {
  return `http://${cfg.proxyApiBind}:${cfg.proxyApiPort}`;
}

export function ensureArtifact(
  cfg: OchotonaConfig,
  artifact: TraefikArtifact,
  onLog: (msg: string) => void = () => {},
): { binaryPath: string; digest: string } {
  const dir = path.join(cfg.componentsDir, "traefik");
  const binPath = path.join(dir, `traefik-${artifact.version}`);
  const digestPath = binPath + ".sha256";
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(binPath) && fs.existsSync(digestPath)) {
    const recorded = fs.readFileSync(digestPath, "utf8").trim();
    if (recorded === artifact.sha256) {
      onLog(`traefik ${artifact.version} already cached with verified digest`);
      return { binaryPath: binPath, digest: artifact.sha256 };
    }
    throw new Error(
      `Cached traefik binary at ${binPath} does not match catalog digest; refusing to use it`,
    );
  }
  const tarball = path.join(dir, `traefik_v${artifact.version}_${artifact.platform}.tar.gz`);
  onLog(`downloading ${artifact.url}`);
  execFileSync("curl", ["-sSLf", "-o", tarball, artifact.url], { stdio: "inherit" });
  const digest = sha256File(tarball);
  if (digest !== artifact.sha256) {
    fs.rmSync(tarball, { force: true });
    throw new Error(
      `Digest mismatch for ${artifact.url}: expected ${artifact.sha256}, got ${digest}`,
    );
  }
  onLog(`digest verified: ${digest}`);
  execFileSync("tar", ["-xzf", tarball, "-C", dir, "traefik"]);
  fs.renameSync(path.join(dir, "traefik"), binPath);
  fs.chmodSync(binPath, 0o755);
  fs.writeFileSync(digestPath, digest + "\n");
  fs.rmSync(tarball, { force: true });
  return { binaryPath: binPath, digest };
}

export function sha256File(file: string): string {
  const hash = crypto.createHash("sha256");
  const buf = fs.readFileSync(file);
  hash.update(buf);
  return hash.digest("hex");
}

export function writeStaticConfig(cfg: OchotonaConfig): string {
  const dynamicFile = path.join(cfg.proxyConfigDir, "traefik-dynamic.yaml");
  const staticConfig = {
    entryPoints: {
      web: { address: `${cfg.proxyBind}:${cfg.proxyPort}` },
      traefik: { address: `${cfg.proxyApiBind}:${cfg.proxyApiPort}` },
    },
    api: { dashboard: false, insecure: true },
    providers: {
      file: { filename: dynamicFile, watch: true },
    },
    log: {
      filePath: path.join(cfg.stateDir, "traefik.log"),
      level: "INFO",
    },
    accessLog: { filePath: path.join(cfg.stateDir, "traefik-access.log") },
  };
  const staticPath = path.join(cfg.proxyConfigDir, "traefik-static.yaml");
  fs.writeFileSync(staticPath, stringify(staticConfig, { lineWidth: 0 }));
  return staticPath;
}

export class TraefikManager {
  private child: ChildProcess | null = null;

  constructor(
    private cfg: OchotonaConfig,
    private db: Database.Database,
    private mode: "process" | "external" = "process",
  ) {}

  /** Configured run mode (process | external/digest-pinned container). */
  getMode(): "process" | "external" {
    return this.mode;
  }

  /** Install (fetch + verify) and start the managed proxy. */
  async start(artifact: TraefikArtifact): Promise<ComponentRecord> {
    const { binaryPath, digest } = ensureArtifact(this.cfg, artifact);
    if (this.mode === "process") {
      const staticPath = writeStaticConfig(this.cfg);
      // Ensure a dynamic config file exists before the proxy starts.
      const dynamicPath = path.join(this.cfg.proxyConfigDir, "traefik-dynamic.yaml");
      if (!fs.existsSync(dynamicPath)) {
        fs.writeFileSync(dynamicPath, "http:\n  routers: {}\n  services: {}\n");
      }
      this.child = spawn(binaryPath, ["--configfile", staticPath], {
        stdio: "ignore",
        detached: false,
      });
      this.child.on("exit", (code) => {
        setMeta(this.db, "proxy_child_exit", String(code));
        this.child = null;
      });
    }
    const record: ComponentRecord = {
      name: "traefik",
      version: artifact.version,
      artifactDigest: digest,
      state: "running",
      installedAt: new Date().toISOString(),
      statePath: this.cfg.proxyConfigDir,
    };
    this.db
      .prepare(
        `INSERT INTO components (name, version, artifact_digest, state, installed_at, state_path)
         VALUES (@name, @version, @artifactDigest, @state, @installedAt, @statePath)
         ON CONFLICT(name) DO UPDATE SET version=@version, artifact_digest=@artifactDigest,
           state=@state, installed_at=@installedAt, state_path=@statePath`,
      )
      .run(record);
    setMeta(this.db, "proxy_mode", this.mode);
    return record;
  }

  /** Wait until the proxy API answers, within a bounded timeout. */
  async waitReady(timeoutMs = 15000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${traefikApiBase(this.cfg)}/api/overview`, {
          signal: AbortSignal.timeout(1500),
        });
        if (res.ok) return true;
      } catch {
        // not ready yet
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return false;
  }

  /** Observe actual router state through the proxy's own API. */
  async observeRouters(): Promise<ObservedRouter[]> {
    try {
      const res = await fetch(`${traefikApiBase(this.cfg)}/api/http/routers`, {
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return [];
      const routers = (await res.json()) as {
        name: string;
        rule?: string;
        service?: string;
        status?: string;
      }[];
      return routers
        .filter((r) => r.name.startsWith("ochotona-"))
        .map((r) => ({
          name: r.name,
          enabled: (r.status ?? "").toLowerCase() === "enabled",
        }));
    } catch {
      return [];
    }
  }

  async health(): Promise<{
    reachable: boolean;
    /** Version reported by the proxy itself via /api/overview, or null
     *  when it could not be read. Never a desired/target value. */
    version: string | null;
    detail: string;
    checkedAt: string;
  }> {
    const checkedAt = new Date().toISOString();
    try {
      const res = await fetch(`${traefikApiBase(this.cfg)}/api/overview`, {
        signal: AbortSignal.timeout(2000),
      });
      if (!res.ok) {
        return { reachable: false, version: null, detail: `HTTP ${res.status}`, checkedAt };
      }
      const overview = (await res.json()) as { version?: unknown };
      const version =
        typeof overview.version === "string" && overview.version.length > 0
          ? overview.version
          : null;
      return {
        reachable: true,
        version,
        detail: `api reachable, version ${version ?? "unknown"}`,
        checkedAt,
      };
    } catch (err) {
      return {
        reachable: false,
        version: null,
        detail: err instanceof Error ? err.message : "unreachable",
        checkedAt,
      };
    }
  }

  stop(): void {
    if (this.child) {
      this.child.kill("SIGTERM");
      this.child = null;
    }
    this.db
      .prepare("UPDATE components SET state = 'stopped' WHERE name = 'traefik'")
      .run();
  }

  getComponent(): ComponentRecord | null {
    const row = this.db
      .prepare("SELECT * FROM components WHERE name = 'traefik'")
      .get() as
      | {
          name: string;
          version: string;
          artifact_digest: string;
          state: string;
          installed_at: string;
          state_path: string | null;
        }
      | undefined;
    if (!row) return null;
    return {
      name: row.name,
      version: row.version,
      artifactDigest: row.artifact_digest,
      state: row.state as ComponentRecord["state"],
      installedAt: row.installed_at,
      statePath: row.state_path,
    };
  }
}