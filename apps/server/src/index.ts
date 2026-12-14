import path from "node:path";
import fs from "node:fs";
import { loadConfig, APP_VERSION } from "./config.js";
import { openDb } from "./db.js";
import { AuthManager } from "./auth.js";
import { TraefikManager, writeStaticConfig, type TraefikArtifact } from "./traefik.js";
import { buildApp } from "./app.js";
import { loadSelection } from "./selection.js";

/**
 * Default managed-component artifact for the local slice.
 *
 * In a full installation this comes from the independently versioned
 * compatibility catalog (see catalog/ and docs/updates.md). The digest below
 * was verified against the official upstream release checksums asset:
 * https://github.com/traefik/traefik/releases/tag/v3.8.2
 */
export const DEFAULT_TRAEFIK_ARTIFACT: TraefikArtifact = {
  version: "3.8.2",
  url: "https://github.com/traefik/traefik/releases/download/v3.8.2/traefik_v3.8.2_linux_amd64.tar.gz",
  sha256: "f2e544f0d445b084085cedde63385810ad28713edecbc6f37969bceb7f407b34",
  platform: "linux_amd64",
};

export async function main(): Promise<void> {
  const cfg = loadConfig();
  const artifact = loadSelection(cfg.componentsDir) ?? DEFAULT_TRAEFIK_ARTIFACT;
  const db = openDb(cfg.dbPath);
  const auth = new AuthManager(db);
  const mode = (process.env.OCHOTONA_PROXY_MODE ?? "process") as "process" | "external";
  const traefik = new TraefikManager(cfg, db, mode);

  if (mode === "external") {
    // Ensure the configuration files exist for the separately running proxy
    // before it (re)loads; writes are idempotent.
    writeStaticConfig(cfg);
    const dynamicPath = path.join(cfg.proxyConfigDir, "traefik-dynamic.yaml");
    if (!fs.existsSync(dynamicPath)) {
      fs.writeFileSync(dynamicPath, "http:\n  routers: {}\n  services: {}\n");
    }
  }

  if (mode === "process") {
    const installed = traefik.getComponent();
    if (!installed || installed.state !== "running") {
      console.log(
        `[ochotona] provisioning managed traefik ${artifact.version} (first download requires connectivity; cached artifacts work offline)`,
      );
      try {
        await traefik.start(artifact);
        const ready = await traefik.waitReady();
        console.log(`[ochotona] proxy api ready: ${ready}`);
      } catch (err) {
        console.error(`[ochotona] proxy provisioning failed: ${(err as Error).message}`);
        console.error("[ochotona] continuing without proxy; UI remains available");
      }
    } else {
      // Restart the managed process for the selected version.
      await traefik.start(artifact);
      await traefik.waitReady();
    }
  }

  const webDist = process.env.OCHOTONA_WEB_DIST ?? path.resolve(process.cwd(), "apps/web/dist");
  const app = await buildApp({ cfg, db, auth, traefik, webDist });
  await app.listen({ host: cfg.uiBind, port: cfg.uiPort });
  console.log(`[ochotona] ${APP_VERSION} listening on http://${cfg.uiBind}:${cfg.uiPort}`);
  console.log(`[ochotona] state dir: ${cfg.stateDir}`);

  const shutdown = async () => {
    traefik.stop();
    await app.close();
    db.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (process.argv[1] && process.argv[1].endsWith("index.js")) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}