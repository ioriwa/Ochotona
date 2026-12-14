#!/usr/bin/env bash
#
# Ochotona local vertical slice — end-to-end demonstration.
#
# Provisions the original upstream Traefik artifact (downloaded and SHA-256
# verified on first run), starts the Ochotona application, and exercises:
#   - admin setup and authentication
#   - service create/list/edit/delete through the API
#   - plan -> confirm -> apply with observed proxy state
#   - real traffic through the managed proxy (Host-rule routing)
#   - state retention across an application restart
#   - backup -> state loss -> restore -> traffic recovery
#   - negative cases: unsupported reachability, invalid confirm token,
#     tampered backup archive
#
# All fixtures are synthetic (127.0.0.1 upstreams, demo names). No private
# network details. Requires: node >= 20, curl, tar, and connectivity for the
# first Traefik artifact download (cached afterwards).
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

STATE_DIR="${DEMO_STATE_DIR:-$REPO_ROOT/.demo-state}"
UI_PORT="${DEMO_UI_PORT:-18317}"
PROXY_PORT="${DEMO_PROXY_PORT:-18080}"
PROXY_API_PORT="${DEMO_PROXY_API_PORT:-19317}"
ECHO_PORT="${DEMO_ECHO_PORT:-13999}"
ADMIN_PASSWORD="demo-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')"

UI="http://127.0.0.1:${UI_PORT}"
PROXY="http://127.0.0.1:${PROXY_PORT}"
JAR="$(mktemp)"
PIDS=()
PASS=0
FAIL=0

log()  { printf '\n=== %s ===\n' "$*"; }
ok()   { PASS=$((PASS+1)); printf 'PASS: %s\n' "$*"; }
bad()  { FAIL=$((FAIL+1)); printf 'FAIL: %s\n' "$*"; }

check() { # check <description> <command...>
  local desc="$1"; shift
  if "$@" > /dev/null 2>&1; then ok "$desc"; else bad "$desc (command: $*)"; fi
}

cleanup() {
  for pid in "${PIDS[@]:-}"; do kill "$pid" 2>/dev/null || true; done
  rm -f "$JAR"
}
trap cleanup EXIT

require() {
  command -v "$1" > /dev/null 2>&1 || { echo "Missing required tool: $1" >&2; exit 1; }
}
require node; require curl; require tar

# ---------------------------------------------------------------- build
log "Build (server + web)"
if [ ! -f apps/server/dist/index.js ] || [ ! -f apps/web/dist/index.html ]; then
  npm run build > /dev/null 2>&1 || { echo "build failed" >&2; exit 1; }
fi
ok "build artifacts present"

# ---------------------------------------------------------------- upstream echo service
log "Start synthetic upstream echo service on 127.0.0.1:${ECHO_PORT}"
node -e 'require("http").createServer((q,s)=>{s.end("echo:ok "+q.url+"\n")}).listen('"${ECHO_PORT}"',"127.0.0.1")' &
PIDS+=($!)
sleep 0.5
check "echo upstream reachable" curl -sf "http://127.0.0.1:${ECHO_PORT}/"

# ---------------------------------------------------------------- application start
log "Start Ochotona application (state: ${STATE_DIR})"
export OCHOTONA_STATE_DIR="$STATE_DIR" \
       OCHOTONA_UI_PORT="$UI_PORT" \
       OCHOTONA_PROXY_PORT="$PROXY_PORT" \
       OCHOTONA_PROXY_API_PORT="$PROXY_API_PORT" \
       OCHOTONA_WEB_DIST="$REPO_ROOT/apps/web/dist"
node apps/server/dist/index.js > "$STATE_DIR-server.log" 2>&1 &
PIDS+=($!)

for i in $(seq 1 60); do
  curl -sf "$UI/api/health" > /dev/null 2>&1 && break
  sleep 1
done
check "application health endpoint" curl -sf "$UI/api/health"
grep -q "digest verified" "$STATE_DIR-server.log" \
  && ok "traefik artifact downloaded with verified SHA-256" \
  || { grep -q "already cached with verified digest" "$STATE_DIR-server.log" \
       && ok "traefik artifact served from verified cache" \
       || bad "traefik artifact provisioning not confirmed"; }
check "proxy API reachable" curl -sf "http://127.0.0.1:${PROXY_API_PORT}/api/overview"

# ---------------------------------------------------------------- auth
log "Admin setup and authentication"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$UI/api/auth/setup" \
  -H 'content-type: application/json' -d "{\"password\":\"$ADMIN_PASSWORD\"}")
[ "$code" = "200" ] && ok "admin setup accepted" || bad "admin setup returned $code"
code=$(curl -s -o /dev/null -w '%{http_code}' "$UI/api/services")
[ "$code" = "401" ] && ok "unauthenticated product access refused (401)" || bad "unauthenticated access returned $code"

login() { # sessions are in-memory; a restart requires a fresh login
  curl -s -o /dev/null -c "$JAR" -X POST "$UI/api/auth/login" \
    -H 'content-type: application/json' -d "{\"password\":\"$ADMIN_PASSWORD\"}"
}
api() { # api <method> <path> [json]
  local method="$1" path="$2" json="${3:-}"
  if [ -n "$json" ]; then
    curl -s -b "$JAR" -c "$JAR" -X "$method" "$UI$path" -H 'content-type: application/json' -d "$json"
  else
    curl -s -b "$JAR" -c "$JAR" -X "$method" "$UI$path"
  fi
}
code=$(curl -s -o /dev/null -w '%{http_code}' -b "$JAR" -X POST "$UI/api/auth/login" \
  -H 'content-type: application/json' -d "{\"password\":\"wrong-password-wrong\"}")
[ "$code" = "401" ] && ok "wrong password refused (401)" || bad "wrong password returned $code"

# ---------------------------------------------------------------- service lifecycle
log "Create service 'demo' through the API"
resp=$(api POST /api/services '{"spec":{"name":"demo","upstream":{"host":"127.0.0.1","port":'"${ECHO_PORT}"',"protocol":"http"},"reachability":"local"}}')
echo "$resp" | grep -q '"status":"draft"' && ok "service created as desired state (draft)" || bad "create failed: $resp"

log "Negative: unsupported public reachability is refused"
code=$(curl -s -o /dev/null -w '%{http_code}' -b "$JAR" -X POST "$UI/api/services" \
  -H 'content-type: application/json' \
  -d '{"spec":{"name":"exposed","upstream":{"host":"127.0.0.1","port":80},"reachability":"public"}}')
[ "$code" = "400" ] && ok "public reachability refused (400)" || bad "public reachability returned $code"

log "Plan -> confirm -> apply"
plan=$(api GET /api/plan)
echo "$plan" | grep -q '"accessExpanding":true' && ok "plan flags access-expanding change" || bad "plan missing access flag: $plan"
TOKEN=$(echo "$plan" | grep -o '"confirmToken":"[a-f0-9]*"' | cut -d'"' -f4)
code=$(curl -s -o /dev/null -w '%{http_code}' -b "$JAR" -X POST "$UI/api/apply" \
  -H 'content-type: application/json' -d '{"confirmToken":"bogus-token-value"}')
[ "$code" = "400" ] && ok "invalid confirm token refused (400)" || bad "invalid token returned $code"
applied=$(api POST /api/apply "{\"confirmToken\":\"$TOKEN\"}")
echo "$applied" | grep -q '"status":"applied"' && ok "apply observed and recorded" || bad "apply failed: $applied"
code=$(curl -s -o /dev/null -w '%{http_code}' -b "$JAR" -X POST "$UI/api/apply" \
  -H 'content-type: application/json' -d "{\"confirmToken\":\"$TOKEN\"}")
[ "$code" = "400" ] && ok "confirm token is single-use (replay refused)" || bad "token replay returned $code"

# ---------------------------------------------------------------- traffic
log "Traffic through the managed proxy"
body=$(curl -s -H 'Host: demo.ochotona.local' "$PROXY/")
echo "$body" | grep -q 'echo:ok' && ok "request routed to upstream via Host rule" || bad "proxy traffic failed: $body"
code=$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: unknown.ochotona.local' "$PROXY/")
[ "$code" = "404" ] && ok "unconfigured host not routed (404)" || bad "unknown host returned $code"

log "Edit service and re-apply"
SID=$(echo "$plan" | grep -o '"serviceId":"[a-f0-9-]*"' | head -1 | cut -d'"' -f4)
api PUT "/api/services/$SID" '{"spec":{"name":"demo","upstream":{"host":"127.0.0.1","port":'"${ECHO_PORT}"',"protocol":"http"},"reachability":"local"}}' > /dev/null
plan=$(api GET /api/plan)
TOKEN=$(echo "$plan" | grep -o '"confirmToken":"[a-f0-9]*"' | cut -d'"' -f4)
api POST /api/apply "{\"confirmToken\":\"$TOKEN\"}" | grep -q '"status":"applied"' \
  && ok "edit re-applied" || bad "edit re-apply failed"

log "Delete service and re-apply"
api DELETE "/api/services/$SID" > /dev/null
plan=$(api GET /api/plan)
echo "$plan" | grep -q '"kind":"remove"' && ok "deletion appears in plan as removal" || bad "deletion missing from plan"
TOKEN=$(echo "$plan" | grep -o '"confirmToken":"[a-f0-9]*"' | cut -d'"' -f4)
api POST /api/apply "{\"confirmToken\":\"$TOKEN\"}" | grep -q '"status":"applied"' \
  && ok "removal applied" || bad "removal apply failed"
code=$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: demo.ochotona.local' "$PROXY/")
[ "$code" = "404" ] && ok "deleted service no longer routed (404)" || bad "deleted service still routed: $code"

# ---------------------------------------------------------------- restart persistence
log "Restart the application; verify state and traffic retention"
# Recreate the service so traffic can be checked after restart. This also
# exercises delete -> recreate with the same name: soft-deleted rows must
# not block name reuse (regression for the v1 UNIQUE-constraint bug).
resp=$(api POST /api/services '{"spec":{"name":"demo","upstream":{"host":"127.0.0.1","port":'"${ECHO_PORT}"',"protocol":"http"},"reachability":"local"}}')
echo "$resp" | grep -q '"status":"draft"' && ok "recreate after delete accepted" || bad "recreate after delete failed: $resp"
plan=$(api GET /api/plan)
TOKEN=$(echo "$plan" | grep -o '"confirmToken":"[a-f0-9]*"' | cut -d'"' -f4)
api POST /api/apply "{\"confirmToken\":\"$TOKEN\"}" > /dev/null
APP_PID=$(jobs -p | tail -1)
# Kill only the app (and its managed proxy child), keep the echo upstream.
kill $APP_PID 2>/dev/null; sleep 1
node apps/server/dist/index.js >> "$STATE_DIR-server.log" 2>&1 &
PIDS+=($!)
for i in $(seq 1 60); do
  curl -sf "$UI/api/health" > /dev/null 2>&1 && break
  sleep 1
done
login
post_state=$(curl -s -b "$JAR" -c "$JAR" "$UI/api/state")
echo "$post_state" | grep -q '"name":"demo"' && ok "service survived restart" || bad "service lost across restart: $post_state"
echo "$post_state" | grep -q '"status":"applied"' && ok "applied status persisted" || bad "applied status not persisted"
body=$(curl -s -H 'Host: demo.ochotona.local' "$PROXY/")
echo "$body" | grep -q 'echo:ok' && ok "traffic works after restart" || bad "traffic after restart failed: $body"

# ---------------------------------------------------------------- backup / restore
log "Backup, simulate state loss, restore"
backup_resp=$(api POST /api/backup)
BACKUP=$(echo "$backup_resp" | grep -o '"path":"[^"]*"' | cut -d'"' -f4)
[ -f "$BACKUP" ] && ok "backup archive created: $BACKUP" || bad "backup failed: $backup_resp"

APP_PID=$(jobs -p | tail -1)
kill $APP_PID 2>/dev/null; sleep 1
# Simulate data loss: remove the database (keep cached component artifact).
rm -f "$STATE_DIR/ochotona.db" "$STATE_DIR/ochotona.db-wal" "$STATE_DIR/ochotona.db-shm"

restore_out=$(OCHOTONA_STATE_DIR="$STATE_DIR" node apps/server/dist/cli.js restore "$BACKUP" --yes 2>&1)
echo "$restore_out" | grep -q "Restore complete" && ok "restore accepted validated backup" || bad "restore failed: $restore_out"

node apps/server/dist/index.js >> "$STATE_DIR-server.log" 2>&1 &
PIDS+=($!)
for i in $(seq 1 60); do
  curl -sf "$UI/api/health" > /dev/null 2>&1 && break
  sleep 1
done
login
restored=$(curl -s -b "$JAR" -c "$JAR" "$UI/api/state")
echo "$restored" | grep -q '"name":"demo"' && ok "service recovered from backup" || bad "restore did not recover service: $restored"
body=$(curl -s -H 'Host: demo.ochotona.local' "$PROXY/")
echo "$body" | grep -q 'echo:ok' && ok "traffic works after restore" || bad "traffic after restore failed: $body"

log "Negative: tampered backup archive is refused"
cp "$BACKUP" /tmp/ochotona-tampered-$$.tar.gz
mkdir -p /tmp/ochotona-tamper-$$.d
tar -xzf /tmp/ochotona-tampered-$$.tar.gz -C /tmp/ochotona-tamper-$$.d
printf 'corruption' >> /tmp/ochotona-tamper-$$.d/ochotona.db
(cd /tmp/ochotona-tamper-$$.d && tar -czf /tmp/ochotona-tampered-out-$$.tar.gz .)
tamper_out=$(OCHOTONA_STATE_DIR="$STATE_DIR" node apps/server/dist/cli.js restore /tmp/ochotona-tampered-out-$$.tar.gz --yes 2>&1) || true
echo "$tamper_out" | grep -q "refused" && ok "tampered archive refused" || bad "tampered archive not refused: $tamper_out"
rm -rf /tmp/ochotona-tamper-$$.d /tmp/ochotona-tampered-$$.tar.gz /tmp/ochotona-tampered-out-$$.tar.gz

# ---------------------------------------------------------------- summary
log "Summary"
printf 'PASS: %d  FAIL: %d\n' "$PASS" "$FAIL"
if [ "$FAIL" -gt 0 ]; then
  echo "Server log tail:"; tail -20 "$STATE_DIR-server.log"
  exit 1
fi
echo "Vertical slice demonstration complete."