import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { createBackup, restoreBackup } from "./backup.js";

/**
 * Local product backup/restore CLI.
 *
 * Backup covers the full persisted slice: database, rendered proxy
 * configuration, and component installation records — not just policy files.
 * Restore validates the archive and refuses stale/incompatible state.
 */

function usage(): never {
  console.error("Usage:\n  ochotona-cli backup [--out <file.tar.gz>]\n  ochotona-cli restore <archive.tar.gz> --yes");
  process.exit(2);
}

export function runCli(argv: string[]): number {
  const [command, ...rest] = argv;
  const cfg = loadConfig();
  if (command === "backup") {
    const outIdx = rest.indexOf("--out");
    const outPath = outIdx >= 0 ? rest[outIdx + 1] : undefined;
    const db = openDb(cfg.dbPath);
    const result = createBackup(db, cfg, outPath);
    db.close();
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  if (command === "restore") {
    const archive = rest[0];
    if (!archive || !rest.includes("--yes")) {
      console.error("restore requires an archive path and explicit --yes confirmation");
      return 2;
    }
    const report = restoreBackup(archive, cfg);
    for (const w of report.warnings) {
      console.warn(`[ochotona] WARNING: ${w}`);
    }
    console.log("Restore complete. Restart the application to load restored state.");
    return 0;
  }
  usage();
}

if (process.argv[1] && process.argv[1].endsWith("cli.js")) {
  process.exit(runCli(process.argv.slice(2))); }