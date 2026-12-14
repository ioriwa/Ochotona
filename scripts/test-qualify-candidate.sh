#!/usr/bin/env bash
#
# Regression tests for scripts/qualify-candidate.mjs failure handling:
#   - unknown version: no crash (TypeError), no junk qualification record,
#     catalog left untouched
#   - catalog with a foreign artifact host: rejected via the origin
#     allowlist, still handled without writing records
#
# Runs offline: a stub `curl` that always fails is put first on PATH, so no
# test can reach the network. All scratch state lives in a temp directory;
# nothing in the repository working tree is modified.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

PASS=0
FAIL=0
ok()  { PASS=$((PASS+1)); printf 'PASS: %s\n' "$*"; }
bad() { FAIL=$((FAIL+1)); printf 'FAIL: %s\n' "$*"; }

TMP="$(mktemp -d)"
STUBBIN="$(mktemp -d)"
trap 'rm -rf "$TMP" "$STUBBIN"' EXIT

cat > "$STUBBIN/curl" <<'STUB'
#!/bin/sh
echo "stub curl: network disabled in this test" >&2
exit 22
STUB
chmod +x "$STUBBIN/curl"

ZERO_SHA="0000000000000000000000000000000000000000000000000000000000000000"

write_catalog() { # write_catalog <file> <artifact-url>
  cat > "$1" <<JSON
{
  "catalogVersion": 1,
  "revision": "test.1",
  "components": {
    "traefik": {
      "3.8.2": {
        "status": "withheld",
        "withheldReason": "synthetic test entry",
        "platforms": {
          "linux_amd64": { "url": "$2", "sha256": "$ZERO_SHA" }
        }
      }
    }
  }
}
JSON
}

run_qualify() { # run_qualify <catalog-file> <version> — captures output+rc
  # --record-dir keeps synthetic runs from overwriting committed records in
  # catalog/qualification (the real repository directory).
  OUT="$(PATH="$STUBBIN:$PATH" node scripts/qualify-candidate.mjs \
    --component traefik --version "$2" --catalog "$1" \
    --record-dir "$TMP/records" \
    --cache-dir "$TMP/cache" --workdir "$TMP/work" 2>&1)"
  RC=$?
}

command -v node >/dev/null || { echo "node required" >&2; exit 1; }

# Prerequisite: qualify-candidate.mjs imports the compiled
# apps/server/dist/catalog.js. Fail fast with an actionable message instead
# of confusing downstream failures on a runner that has not built yet
# (review-3 finding R3-1).
if [ ! -f "$REPO_ROOT/apps/server/dist/catalog.js" ]; then
  echo "FAIL: apps/server/dist/catalog.js missing — run 'npm run build' before this script" >&2
  exit 1
fi

# ------------------------------------------------------------- unknown version
log_ok() { ok "$*"; }
CATALOG="$TMP/catalog-ok.json"
write_catalog "$CATALOG" "https://github.com/traefik/traefik/releases/download/v3.8.2/traefik_v3.8.2_linux_amd64.tar.gz"
cp "$CATALOG" "$TMP/catalog-ok.orig.json"

run_qualify "$CATALOG" "9.9.9"
[ "$RC" -ne 0 ] && log_ok "unknown version exits non-zero (rc=$RC)" || bad "unknown version exited 0"
echo "$OUT" | grep -q "TypeError" && bad "unknown version crashed with TypeError" || log_ok "unknown version does not crash"
echo "$OUT" | grep -q "no qualification record written" && log_ok "unknown version reports no record written" || bad "missing 'no record written' notice: $OUT"
[ ! -e "catalog/qualification/traefik-9.9.9.json" ] && log_ok "no junk qualification record for unknown version" || bad "junk record written for unknown version"
cmp -s "$CATALOG" "$TMP/catalog-ok.orig.json" && log_ok "catalog left untouched for unknown version" || bad "catalog was modified for unknown version"

# ------------------------------------------------------- foreign host catalog
ATTACKER="https://attacker.example/traefik/traefik/releases/download/v3.8.2/traefik_v3.8.2_linux_amd64.tar.gz"
CATALOG2="$TMP/catalog-foreign.json"
write_catalog "$CATALOG2" "$ATTACKER"
rm -f "$TMP/catalog-foreign.cache.json"

run_qualify "$CATALOG2" "3.8.2"
[ "$RC" -ne 0 ] && log_ok "foreign-host catalog exits non-zero (rc=$RC)" || bad "foreign-host catalog accepted"
echo "$OUT" | grep -qi "allowlisted upstream origin" && log_ok "foreign host rejected via allowlist message" || bad "missing allowlist rejection message: $OUT"
echo "$OUT" | grep -q "TypeError" && bad "foreign-host catalog crashed" || log_ok "foreign-host catalog handled without crash"
[ ! -e "catalog/qualification/traefik-3.8.2-test.json" ] && [ ! -e "$TMP/qualify-record-3.8.2.json" ] && log_ok "no record written for rejected foreign catalog" || bad "record written for foreign catalog"

# -------------------------------------------- revision bump on metadata change
# Review-4 info (H2): when a qualification run changes catalog metadata
# (here: withheld reason changes), the catalog revision and generatedAt must
# be bumped so consumers can distinguish catalog identities.
CATALOG3="$TMP/catalog-bump.json"
write_catalog "$CATALOG3" "https://github.com/traefik/traefik/releases/download/v3.8.2/traefik_v3.8.2_linux_amd64.tar.gz"
run_qualify "$CATALOG3" "3.8.2"
NEW_REV="$(node -p "JSON.parse(require('fs').readFileSync('$CATALOG3','utf8')).revision" 2>/dev/null)"
GEN_AT="$(node -p "JSON.parse(require('fs').readFileSync('$CATALOG3','utf8')).generatedAt ?? ''" 2>/dev/null)"
STATUS3="$(node -p "JSON.parse(require('fs').readFileSync('$CATALOG3','utf8')).components.traefik['3.8.2'].status" 2>/dev/null)"
[ "$NEW_REV" != "test.1" ] && [ -n "$NEW_REV" ] && log_ok "metadata change bumps catalog revision (test.1 -> $NEW_REV)" || bad "revision not bumped after metadata change (got '$NEW_REV')"
[ -n "$GEN_AT" ] && log_ok "generatedAt refreshed on metadata change ($GEN_AT)" || bad "generatedAt missing after metadata change"
[ "$STATUS3" = "withheld" ] && log_ok "failed qualification keeps entry withheld" || bad "entry status after failed qualify: $STATUS3"

# ------------------------------------------------- qualified record hygiene
# Review-3 finding R3-3: a qualified qualification record must not carry a
# withheldReason field (the code only reads it for withheld outcomes; a
# stale field on a qualified record is misleading).
if QH_OUT="$(node -e '
const fs = require("fs");
const dir = "catalog/qualification";
const bad = [];
for (const f of fs.readdirSync(dir)) {
  if (!f.endsWith(".json")) continue;
  const r = JSON.parse(fs.readFileSync(dir + "/" + f, "utf8"));
  if (r.passed === true && Object.prototype.hasOwnProperty.call(r, "withheldReason")) bad.push(f);
}
if (bad.length) { console.error(bad.join(", ")); process.exit(1); }
' 2>&1)"; then
  log_ok "qualified qualification records carry no withheldReason"
else
  bad "qualified record carries withheldReason: $QH_OUT"
fi

# ------------------------------------------------- repository records intact
# Synthetic runs must never touch the committed qualification records.
if node -e '
const r = JSON.parse(require("fs").readFileSync("catalog/qualification/traefik-3.8.2.json", "utf8"));
if (r.passed !== true) { console.error("committed record no longer qualified"); process.exit(1); }
' 2>&1; then
  log_ok "committed qualification records untouched by synthetic runs"
else
  bad "synthetic run modified committed qualification records"
fi

printf '\nPASS: %d  FAIL: %d\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] || exit 1
echo "qualify-candidate regression tests complete."
