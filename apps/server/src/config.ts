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
  /** Address the managed proxy binds (local-only enforcement boundary). */
  proxyBind: string;
  proxyPort: number;
  /** Port Ochotona's own API/UI listens on. */
  uiBind: string;
  uiPort: number;
  /** Internal Traefik API entrypoint used for observation. */
  proxyApiBind: string;
  proxyApiPort: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): OchotonaConfig {
  const stateDir = env.OCHOTONA_STATE_DIR ?? path.resolve(process.cwd(), ".ochotona");
  fs.mkdirSync(stateDir, { recursive: true });
  // In container deployments the rendered configuration may live on a shared
  // volume instead of under the state directory.
  const proxyConfigDir = env.OCHOTONA_PROXY_CONFIG_DIR
    ? path.resolve(env.OCHOTONA_PROXY_CONFIG_DIR)
    : path.join(stateDir, "traefik");
  fs.mkdirSync(proxyConfigDir, { recursive: true });
  return {
    stateDir,
    dbPath: path.join(stateDir, "ochotona.db"),
    proxyConfigDir,
    componentsDir: path.join(stateDir, "components"),
    backupDir: path.join(stateDir, "backups"),
    proxyBind: env.OCHOTONA_PROXY_BIND ?? "127.0.0.1",
    proxyPort: Number(env.OCHOTONA_PROXY_PORT ?? 8080),
    uiBind: env.OCHOTONA_UI_BIND ?? "127.0.0.1",
    uiPort: Number(env.OCHOTONA_UI_PORT ?? 8317),
    proxyApiBind: env.OCHOTONA_PROXY_API_BIND ?? "127.0.0.1",
    proxyApiPort: Number(env.OCHOTONA_PROXY_API_PORT ?? 9317),
  };
}

/** Application version; intentionally independent of component versions. */
export const APP_VERSION = "0.1.0";