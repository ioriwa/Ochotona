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
   * Address the managed proxy binds inside this process' network namespace.
   * This is a listening address, not an enforcement boundary: actual network
   * exposure also depends on container port publishing and host firewalling.
   * Defaults to loopback; non-loopback values are flagged at startup.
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
  const cfg: OchotonaConfig = {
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
  warnNonLoopbackBinds(cfg, onWarning);
  return cfg;
}

const LOOPBACK_BINDS = new Set(["127.0.0.1", "::1", "localhost"]);

export function isLoopbackBind(bind: string): boolean {
  return LOOPBACK_BINDS.has(bind.trim().toLowerCase());
}

/**
 * Flag non-loopback binds honestly instead of accepting them silently.
 * A non-loopback bind is not itself a publication decision (exposure also
 * depends on port publishing and firewalling), but it widens the listening
 * surface and must be a visible, deliberate configuration choice.
 */
export function warnNonLoopbackBinds(
  cfg: OchotonaConfig,
  onWarning: (msg: string) => void = (msg) => console.error(msg),
): void {
  const entries: [string, string, string][] = [
    ["OCHOTONA_PROXY_BIND", cfg.proxyBind, "the managed proxy"],
    ["OCHOTONA_UI_BIND", cfg.uiBind, "the Ochotona API/UI"],
    ["OCHOTONA_PROXY_API_BIND", cfg.proxyApiBind, "the internal proxy API"],
  ];
  for (const [envName, bind, what] of entries) {
    if (!isLoopbackBind(bind)) {
      onWarning(
        `[ochotona] WARNING: ${envName}=${bind} is not a loopback address; ${what} will listen beyond loopback. ` +
          `Actual exposure still depends on container port publishing and host firewalling — confirm this is an intentional, explicitly published surface.`,
      );
    }
  }
}

/** Application version; intentionally independent of component versions. */
export const APP_VERSION = "0.1.0";