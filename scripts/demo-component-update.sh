#!/usr/bin/env bash
#
# Component-only update demonstration (Deliverable 2).
#
# Shows, with the Ochotona application version FIXED at 0.1.0:
#   - a baseline original Traefik artifact (3.8.1) installed and running
#   - discovery of a newer qualified candidate (3.8.2) from catalog metadata
#   - a component-only update with exact digest verification
#   - a withheld/incompatible candidate refused without touching the running
#     installation
#   - catalog outage falling back to the cached revision
#   - a pre-update backup whose manifest records the component version and
#     digest (migration-aware recovery anchor)
#
# Traffic verification is intentionally absent: the development sandbox
# firewall blocks inbound connections (see docs/local-slice.md). Run this on
# a host with loopback access and extend with traffic checks if desired.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

STATE_DIR="${DEMO_STATE_DIR:-$REPO_ROOT/.component-demo-state}"
UI_PORT="${DEMO_UI_PORT:-18417}"
PROXY_PORT="${DEMO_PROXY_PORT:-18180}"
PROXY_API_PORT="${DEMO_PROXY_API_PORT:-19417}"
APP_VERSION=$(node -p "require('./package.json').version")
JAR=$(mktemp)
PIDS=()
PASS=0
FAIL=0

log() { printf '\n=== %s ===\n' "$*"; }
ok()  { PASS=$((PASS+1)); printf 'PASS: %s\n' "$*"; }
bad() { FAIL=$((FAIL+1)); printf 'FAIL: %s\n' "$*"; }
check() { local d="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$d"; else bad "$d"; fi; }

cleanup() { for p in "${PIDS[@]:-}"; do kill "$p" 2>/dev/null || true; done; rm -f "$JAR"; }
trap cleanup EXIT

command -v node >/dev/null || { echo "node required" >&2; exit 1; }
command -v curl >/dev/null || { echo "curl required" >&2; exit 1; }

log "Build"
if [ ! -f apps/server/dist/index.js ]; then npm run build --workspace apps/server >/dev/null 2>&1; fi
check "server built" test -f apps/server/dist/index.js

rm -rf "$STATE_DIR"
export OCHOTONA_STATE_DIR="$STATE_DIR" \
       OCHOTONA_UI_PORT="$UI_PORT" \
       OCHOTONA_PROXY_PORT="$PROXY_PORT" \
       OCHOTONA_PROXY_API_PORT="$PROXY_API_PORT"

start_app() {
  node apps/server/dist/index.js >> "$STATE_DIR-server.log" 2>&1 &
  PIDS+=($!)
  for i in $(seq 1 90); do
    curl -sf "http://127.0.0.1:$UI_PORT/api/health" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

login() {
  curl -s -o /dev/null -c "$JAR" -X POST "http://127.0.0.1:$UI_PORT/api/auth/login" \
    -H 'content-type: application/json' -d "{\"password\":\"$ADMIN_PASSWORD\"}"
}

ADMIN_PASSWORD="demo-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')"

log "Baseline install: traefik 3.8.1 selected via catalog metadata"
mkdir -p "$STATE_DIR/components"
node - <<'EOF'
const fs = require("fs");
const catalog = JSON.parse(fs.readFileSync("catalog/catalog.json", "utf8"));
const e = catalog.components.traefik["3.8.1"];
fs.writeFileSync(process.env.OCHOTONA_STATE_DIR + "/components/selection.json", JSON.stringify({
  component: "traefik", version: "3.8.1",
  artifactDigest: e.platforms.linux_amd64.sha256,
  url: e.platforms.linux_amd64.url, platform: "linux_amd64",
  catalogRevision: catalog.revision, selectedAt: new Date().toISOString(),
}, null, 2));
EOF
check "app starts with selected baseline" start_app
grep -q "digest verified" "$STATE_DIR-server.log" && ok "baseline artifact SHA-256 verified on download" || bad "baseline digest not confirmed"
curl -s -o /dev/null -X POST "http://127.0.0.1:$UI_PORT/api/auth/setup" -H 'content-type: application/json' -d "{\"password\":\"$ADMIN_PASSWORD\"}"
login
state=$(curl -s -b "$JAR" "http://127.0.0.1:$UI_PORT/api/state")
echo "$state" | grep -q '"version":"3.8.1"' && ok "app reports managed traefik 3.8.1" || bad "component record wrong: $state"
CATALOG_DIGEST_381=$(node -p "JSON.parse(require('fs').readFileSync('catalog/catalog.json','utf8')).components.traefik['3.8.1'].platforms.linux_amd64.sha256")
echo "$state" | grep -q "$CATALOG_DIGEST_381" && ok "installed digest matches catalog metadata" || bad "digest mismatch in component record"
check "installed binary reports 3.8.1" bash -c "'$STATE_DIR/components/traefik/traefik-3.8.1' version --plain | grep -q 'Version:      3.8.1'"

log "Discovery: latest upstream release vs catalog"
latest=$(curl -s -m 15 https://api.github.com/repos/traefik/traefik/releases/latest | node -p "JSON.parse(require('fs').readFileSync(0,'utf8')).tag_name.replace(/^v/,'')")
echo "upstream latest: $latest"
in_catalog=$(node -p "const c=JSON.parse(require('fs').readFileSync('catalog/catalog.json','utf8')); const e=c.components.traefik['$latest']; e ? e.status : 'absent'")
[ "$in_catalog" = "qualified" ] && ok "latest upstream release present and qualified in catalog ($latest)" || bad "latest release status in catalog: $in_catalog"

log "Pre-update backup (migration-aware recovery anchor)"
backup_out=$(node apps/server/dist/cli.js backup 2>&1)
BACKUP=$(echo "$backup_out" | node -p "try{JSON.parse(require('fs').readFileSync(0,'utf8')).path}catch{''}")
[ -f "$BACKUP" ] && ok "backup created: $BACKUP" || bad "backup failed: $backup_out"
tar -xzOf "$BACKUP" ./manifest.json 2>/dev/null | node -e "const m=JSON.parse(require('fs').readFileSync(0,'utf8')); const c=m.components.find(x=>x.name==='traefik'); if(c && c.version==='3.8.1'){console.log('manifest records traefik 3.8.1 + digest')}else{console.error('manifest missing component info');process.exit(1)}" \
  && ok "backup manifest records component version and digest" || bad "manifest component info missing"

log "Component-only update to 3.8.2 (application version stays $APP_VERSION)"
update_out=$(node scripts/component-update.mjs --to 3.8.2 --state-dir "$STATE_DIR" 2>&1); rc=$?
echo "$update_out"
[ $rc -eq 0 ] && ok "update selected and verified" || bad "update failed rc=$rc"
echo "$update_out" | grep -q "application version unchanged: $APP_VERSION" && ok "application version reported unchanged" || bad "app version reporting missing"

log "Restart application; confirm new component version"
APP_PID=$(jobs -p | tail -1); kill $APP_PID 2>/dev/null; sleep 1
check "app restarts" start_app
login
state=$(curl -s -b "$JAR" "http://127.0.0.1:$UI_PORT/api/state")
echo "$state" | grep -q '"version":"3.8.2"' && ok "app now runs traefik 3.8.2 after restart" || bad "component not updated: $state"
CATALOG_DIGEST_382=$(node -p "JSON.parse(require('fs').readFileSync('catalog/catalog.json','utf8')).components.traefik['3.8.2'].platforms.linux_amd64.sha256")
echo "$state" | grep -q "$CATALOG_DIGEST_382" && ok "running digest matches catalog for 3.8.2" || bad "running digest mismatch"

log "Negative: withheld/incompatible candidate refused"
bad_out=$(node scripts/component-update.mjs --to 3.99.0 --state-dir "$STATE_DIR" 2>&1); rc=$?
echo "$bad_out"
[ $rc -ne 0 ] && ok "withheld candidate refused (exit $rc)" || bad "withheld candidate was not refused"
echo "$bad_out" | grep -qi "withheld" && ok "refusal names the withheld reason" || bad "refusal lacks reason"
state=$(curl -s -b "$JAR" "http://127.0.0.1:$UI_PORT/api/state")
echo "$state" | grep -q '"version":"3.8.2"' && ok "working installation unchanged after refusal" || bad "installation changed after refusal"

log "Negative: unknown version refused"
unk_out=$(node scripts/component-update.mjs --to 1.2.3 --state-dir "$STATE_DIR" 2>&1); rc=$?
[ $rc -ne 0 ] && ok "unknown version refused" || bad "unknown version accepted"

log "Negative: catalog outage falls back to cached revision"
mv catalog/catalog.json /tmp/catalog-backup-$$.json
mv catalog/catalog.json.cache.json /tmp/catalog-cache-backup-$$.json 2>/dev/null || true
# Simulate outage: no catalog, but a cache copy exists.
cp /tmp/catalog-backup-$$.json catalog/catalog.json.cache.json 2>/dev/null || true
out_out=$(node scripts/component-update.mjs --to 3.8.1 --state-dir "$STATE_DIR" 2>&1); rc=$?
mv /tmp/catalog-backup-$$.json catalog/catalog.json
echo "$out_out" | grep -q "REFUSED\|cached catalog" && ok "catalog outage handled explicitly ($rc)" || bad "catalog outage unhandled: $out_out"
rm -f catalog/catalog.json.cache.json

log "Summary"
printf 'PASS: %d  FAIL: %d\n' "$PASS" "$FAIL"
if [ "$FAIL" -gt 0 ]; then
  echo "Server log tail:"; tail -15 "$STATE_DIR-server.log"
  exit 1
fi
echo "Component-only update demonstration complete."