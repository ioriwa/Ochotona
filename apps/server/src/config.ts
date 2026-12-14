import path from "node:path";
import fs from "node:fs";

/**
 * Runtime configuration. Everything lives under one state directory so that
 * backup/restore and reinstall have a single, documented boundary.
 */
export interface OchotonaConfig {
  stateDir: string;
  dbPath: string;
  /** Directory holding the rendered Traefik file-provider configuration. */
  proxyConfigDir: string;
  /** Directory holding verified component artifacts and extracted binaries. */
  componentsDir: string;
  backupDir: string;
  /** Path of the compatibility catalog metadata (committed repository file). */
  catalogPath: string;
  /**
   * Explicit opt-in for non-loopback bind addresses (env
   * OCHOTONA_ALLOW_NONLOCAL_BINDS). Without it, any non-loopback bind is
   * refused at startup — local-only operation is enforced in code, not
   * inferred from a DNS name. With it, non-loopback binds are accepted but
   * flagged as non-local everywhere they are surfaced.
   */
  allowNonLocalBinds: boolean;
  /**
   * Address the managed proxy binds inside this process' network namespace.
   * This is a listening address, not an enforcement boundary: actual network
   * exposure also depends on container port publishing and host firewalling.
   * Defaults to loopback; non-loopback values require the explicit opt-in
   * above and are flagged at startup and in the status/state API.
   */
  proxyBind: string;
  proxyPort: number;
  /** Port Ochotona's own API/UI listens on. */
  uiBind: string;
  uiPort: number;
  /** Internal Traefik API entrypoint used for observation. */
  proxyApiBind: string;
  proxyApiPort: number;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  onWarning: (msg: string) => void = (msg) => console.error(msg),
): OchotonaConfig {
  const stateDir = env.OCHOTONA_STATE_DIR ?? path.resolve(process.cwd(), ".ochotona");
  fs.mkdirSync(stateDir, { recursive: true });
  // In container deployments the rendered configuration may live on a shared
  // volume instead of under the state directory.
  const proxyConfigDir = env.OCHOTONA_PROXY_CONFIG_DIR
    ? path.resolve(env.OCHOTONA_PROXY_CONFIG_DIR)
    : path.join(stateDir, "traefik");
  fs.mkdirSync(proxyConfigDir, { recursive: true });
  const allowNonLocalBinds = isTruthyOptIn(
    env.OCHOTONA_ALLOW_NONLOCAL_BINDS,
  );
  const cfg: OchotonaConfig = {
    allowNonLocalBinds,
    stateDir,
    dbPath: path.join(stateDir, "ochotona.db"),
    proxyConfigDir,
    componentsDir: path.join(stateDir, "components"),
    backupDir: path.join(stateDir, "backups"),
    catalogPath: env.OCHOTONA_CATALOG
      ? path.resolve(env.OCHOTONA_CATALOG)
      : path.resolve(process.cwd(), "catalog", "catalog.json"),
    proxyBind: env.OCHOTONA_PROXY_BIND ?? "127.0.0.1",
    proxyPort: Number(env.OCHOTONA_PROXY_PORT ?? 8080),
    uiBind: env.OCHOTONA_UI_BIND ?? "127.0.0.1",
    uiPort: Number(env.OCHOTONA_UI_PORT ?? 8317),
    proxyApiBind: env.OCHOTONA_PROXY_API_BIND ?? "127.0.0.1",
    proxyApiPort: Number(env.OCHOTONA_PROXY_API_PORT ?? 9317),
  };
  enforceLocalOnlyBinds(cfg, onWarning);
  return cfg;
}

const LOOPBACK_BINDS = new Set(["127.0.0.1", "::1", "localhost"]);

export function isLoopbackBind(bind: string): boolean {
  return LOOPBACK_BINDS.has(bind.trim().toLowerCase());
}

/** Only exact, explicit truthy values count as opt-in; everything else is
 *  treated as "not opted in" (fail-closed against typos like "enabled"). */
function isTruthyOptIn(value: string | undefined): boolean {
  const v = (value ?? "").trim().toLowerCase();
  return v === "1" || v === "true";
}

export interface BindEntry {
  /** Environment variable that configures this bind. */
  source: string;
  bind: string;
  /** Human-readable role of the listening surface. */
  role: string;
}

/** All configured listen surfaces, in a stable order. */
export function bindEntries(cfg: OchotonaConfig): BindEntry[] {
  return [
    { source: "OCHOTONA_UI_BIND", bind: cfg.uiBind, role: "the Ochotona API/UI" },
    { source: "OCHOTONA_PROXY_BIND", bind: cfg.proxyBind, role: "the managed proxy" },
    { source: "OCHOTONA_PROXY_API_BIND", bind: cfg.proxyApiBind, role: "the internal proxy API" },
  ];
}

/** Non-loopback entries only; empty when the configuration is local-only. */
export function nonLoopbackBindEntries(cfg: OchotonaConfig): BindEntry[] {
  return bindEntries(cfg).filter((e) => !isLoopbackBind(e.bind));
}

/**
 * Local-only enforcement (PLAN.md milestone 3): local-only operation must be
 * enforced in code, not inferred from a DNS name.
 *
 * - Default binds are loopback.
 * - Any non-loopback bind requires the explicit opt-in
 *   OCHOTONA_ALLOW_NONLOCAL_BINDS=1|true; without it startup is refused.
 * - With the opt-in, non-loopback binds are accepted but flagged with a
 *   startup warning and reported as non-local in the status/state API and
 *   the web UI. A non-loopback bind is still not itself a publication
 *   decision (exposure also depends on port publishing and firewalling).
 */
export function enforceLocalOnlyBinds(
  cfg: OchotonaConfig,
  onWarning: (msg: string) => void = (msg) => console.error(msg),
): void {
  const offenders = nonLoopbackBindEntries(cfg);
  if (offenders.length === 0) return;
  if (!cfg.allowNonLocalBinds) {
    throw new Error(
      `Refusing to start: ${offenders
        .map((e) => `${e.source}=${e.bind}`)
        .join(", ")} ${
          offenders.length === 1
            ? "is not a loopback address"
            : "are not loopback addresses"
        }. ` +
        `This installation enforces local-only operation by binding to loopback addresses. ` +
        `A non-loopback bind requires the explicit opt-in OCHOTONA_ALLOW_NONLOCAL_BINDS=1 ` +
        `and will then be reported as non-local (actual exposure still depends on port ` +
        `publishing and host firewalling).`,
    );
  }
  for (const { source, bind, role } of offenders) {
    onWarning(
      `[ochotona] WARNING: ${source}=${bind} is not a loopback address; ${role} will listen beyond loopback ` +
        `(explicit opt-in OCHOTONA_ALLOW_NONLOCAL_BINDS is active). This installation is NON-LOCAL: the status ` +
        `API and web UI report it as such. Actual exposure still depends on container port publishing and host ` +
        `firewalling — confirm this is an intentional, explicitly published surface.`,
    );
  }
}

/** Application version; intentionally independent of component versions. */
export const APP_VERSION = "0.1.0";