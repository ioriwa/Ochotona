# End-to-end verification runbook (PR #8 vertical slice)

This document describes how to execute the end-to-end verification for the
Ochotona local vertical slice on a host that can actually run it: packaged
startup, admin authentication/session, service create → apply with observed
proxy state, real traffic through the managed proxy, restart persistence, and
backup/restore including tamper refusal.

## Honest verification status (read first)

- **Verified in the development sandbox (no inbound networking, no container
  runtime):** the full unit/integration suite (`apps/server`: 129 tests), the
  web api-client smoke suite (`apps/web`: 5 tests), `tsc --noEmit`
  (server + web), `npm run build`, the 14 offline qualify-candidate checks
  (`scripts/test-qualify-candidate.sh`), and static validation of
  `.github/workflows/e2e.yml`.
- **NOT verified anywhere yet:** the e2e script execution, the Compose bundle
  runtime, and the digest-pinned Traefik container pull. No pass is claimed
  for those. The artifacts below are prepared and ready; they need one actual
  execution on a capable host.
- **Capability needed:** either a GitHub Actions run on the public repository
  (workflow_dispatch on `e2e.yml`), or any normal Linux host with loopback
  networking for the runbook path, plus a Docker daemon for the Compose
  section.

## Option A — GitHub Actions (on demand)

`.github/workflows/e2e.yml` runs two bounded jobs (10-minute timeout each):

1. **unit-and-e2e** — `npm ci`, type-check, server vitest suite, offline
   qualify-candidate checks, build, then
   `scripts/demo-vertical-slice.sh` (full e2e against a real, digest-verified
   Traefik 3.8.2 process).
2. **compose-bundle** — validates `deploy/docker-compose.yml`, builds the
   application image, starts the bundle with the digest-pinned official
   Traefik container, polls the health endpoint on `127.0.0.1:8317`, verifies
   the proxy API is observable from inside the container network, and tears
   everything down (`docker compose down -v`).

The workflow is `workflow_dispatch`-only (not a merge gate) and needs
`contents: read`. Runner minutes on the public repository are the
repository owner's choice.

Trigger: **Actions → e2e → Run workflow** on branch `takumi/local-vertical-slice`
(or `main` once merged).

## Option B — Linux host runbook

Prerequisites: `node >= 20`, `npm`, `curl`, `tar`, a working loopback
interface, and (for the Compose section only) a Docker daemon with the
Docker Compose plugin. Nothing else; the runbook changes no host
configuration.

### 1. Build and static checks

```bash
npm ci --no-audit --no-fund
npx tsc --noEmit --project apps/server
npx tsc --noEmit --project apps/web
npm run build
```

Expected: no output from `tsc` (exit code 0); build completes with the
server compiled and the web bundle emitted (`dist/index.html` under
`apps/web/dist`).

### 2. Unit/integration suite and offline checks

```bash
(cd apps/server && npx vitest run)
(cd apps/web && npx vitest run)
bash scripts/test-qualify-candidate.sh
```

Expected: `Test Files  10 passed (10)` / `Tests  129 passed (129)` for the
server suite, `Tests  5 passed (5)` for the web api-client smoke suite, then
`PASS: 14  FAIL: 0` from the qualify-candidate script.

### 3a. WebUI manual click-through

The scripted demo covers the API level. The browser UI is verified by build
plus the manual flow below — one pass on a host with a browser. Every step
maps to a behavior the backend already enforces; the UI must show it, never
soften it.

Prerequisite: `npm run build`, start with `node apps/server/dist/index.js`
(loopback), open `http://127.0.0.1:8317`, create the admin password.

1. **Exposure indicator (local-only).** The statusbar shows `local only`;
   the hover tooltip explains loopback binds. Restart once with
   `OCHOTONA_ALLOW_NONLOCAL_BINDS=1` and a non-loopback bind configured:
   the statusbar switches to `non-local binds configured` listing
   `source=bind (role)`, and the footer shows the non-local warning with
   the same binds. The warning must not render as a neutral/ok state.
2. **Service validation refusals.** Add service → submit an invalid spec and
   confirm the refusal appears **inside the dialog** and stays until retried
   or cancelled (it must not vanish with the banner): name `Bad_Name`
   (charset), upstream host `http://a` (URL characters), `999.1.1.1`
   (octet above 255), `010.1.1.1` (leading-zero octet), and a host longer
   than 253 characters (length limit). Fix the spec → save succeeds and the
   flash states it is desired state pending apply.
3. **Soft-delete visibility.** Delete a service: it must move to the
   `Deleted — removed on next apply` list (not disappear silently).
   `Review changes` shows the removal; confirm & apply removes the route;
   the deleted entry then reflects the applied removal.
4. **Single-use confirm token (service flow).** After any apply outcome —
   success **or** failure — the plan card disappears; retrying requires a
   fresh plan (the token is spent server-side even on failed applies).
5. **Component update plan flow.** In `Components & updates`: the installed
   version/digest/state is shown; withheld versions show their recorded
   reason and offer no plan button; a qualified non-installed version offers
   `Plan update`. The plan card shows from → to, pinned artifact digest,
   catalog revision, app-version constraint results, coupled-group members
   with their real statuses, and the token expiry. `Confirm & apply update`
   resolves the card after **any** outcome.
6. **Honest apply statuses.** Force each outcome and check the wording:
   - proxy reports the target → banner says applied with the observed
     version;
   - external-mode selection without observed adoption → banner says
     `Not applied — selection recorded only` with the recorded reason;
   - refusal (e.g. dequalify the candidate between plan and apply) → banner
     says `Update refused` with the recorded reason;
   - no silent applies anywhere: no outcome may render as success without
     observed evidence.
7. **Update history.** Every plan refusal, selection, failure and apply from
   steps 5–6 appears in `Update history` with its status badge, observed
   proxy version (when it differs from the target) and the recorded reason.

Expected result of one pass: all seven steps behave as stated. This is a
manual check; it is deliberately not part of the scripted `PASS: 28` count.

### 3. End-to-end vertical slice

```bash
bash scripts/demo-vertical-slice.sh
```

The script uses isolated ports (UI 18317, proxy 18080, proxy API 19317,
echo upstream 13999) and state under `.demo-state/` in the repository
checkout. The first run downloads the official Traefik 3.8.2 artifact and
verifies its SHA-256 against the catalog; it fails loudly if verification
fails. Per phase, the expected PASS lines are:

| Phase | Expected PASS lines |
| --- | --- |
| Build | `build artifacts present` |
| Upstream | `echo upstream reachable` |
| Startup | `application health endpoint`, `traefik artifact downloaded with verified SHA-256` (first run) or `traefik artifact served from verified cache` (later runs), `proxy API reachable` |
| Auth | `admin setup accepted`, `unauthenticated product access refused (401)`, `wrong password refused (401)` |
| Lifecycle | `service created as desired state (draft)`, `public reachability refused (400)`, `plan flags access-expanding change`, `invalid confirm token refused (400)`, `apply observed and recorded`, `confirm token is single-use (replay refused)` |
| Traffic | `request routed to upstream via Host rule`, `unconfigured host not routed (404)` |
| Edit/delete | `edit re-applied`, `deletion appears in plan as removal`, `removal applied`, `deleted service no longer routed (404)` |
| Restart | `recreate after delete accepted`, `service survived restart`, `applied status persisted`, `traffic works after restart` |
| Backup/restore | `backup archive created: <path>`, `restore accepted validated backup`, `service recovered from backup`, `traffic works after restore`, `tampered archive refused` |

The final summary must read `PASS: 28  FAIL: 0` (the count assumes one
artifact-provisioning branch runs; the authoritative signal is `FAIL: 0`).
Any FAIL prints the server log tail and exits non-zero. Cleanup on exit;
re-running is safe (state and cached artifact are reused).

### 4. Compose bundle (requires Docker daemon)

```bash
cd deploy
docker compose config --quiet      # validates the bundle definition
docker compose build               # builds the application image
docker compose up -d               # starts app + digest-pinned traefik:3.8.2
curl -sf http://127.0.0.1:8317/api/health
# expected: {"ok":true,"appVersion":"0.1.0"}
docker compose exec ochotona node -e \
  "fetch('http://traefik:9317/api/overview').then(r=>r.json()).then(j=>console.log('routers:',j.http.routers.length))"
docker compose down -v --remove-orphans
```

Expected: the health endpoint answers on loopback with `appVersion 0.1.0`;
the proxy API overview answers from inside the container network; teardown
removes containers and volumes. Note: the traefik image digest in
`deploy/docker-compose.yml` was read from the Docker Hub API and had **not**
been pulled/verified in the development sandbox — this step is the first real
verification of that digest.

## What each option does NOT cover

- No deployment, release, merge, license or infrastructure decisions.
- Public/remote reachability remains refused by the application; these paths
  verify local-only behavior on loopback.
- The Compose bundle publishes only `127.0.0.1` mappings; changing that is a
  separate, explicit access decision outside this runbook.

## Appendix — `.github/workflows/e2e.yml` (pending `workflow` scope)

The workflow file itself is not committed on this branch yet: the automation
account's OAuth grant has no `workflow` scope, and GitHub rejects pushes that
add or update workflow files without it (observed on 2026-12-14, push of
`063bb2c`). The file below is the exact content to place at
`.github/workflows/e2e.yml` once the repository owner either grants the
scope or pushes the file directly. It was statically validated (YAML parse,
job/step structure) but not executed; executing it requires a
workflow_dispatch run on the public repository.

```yaml
# On-demand end-to-end verification for the Ochotona local vertical slice.
#
# This workflow is NOT a merge gate; it exists to close the verification gap
# that the development sandbox could not cover (no loopback inbound, no
# container runtime): packaged startup, admin auth/session, service
# create -> apply with observed proxy state, real traffic, restart
# persistence, and backup/restore including tamper refusal.
#
# Runner time on this public repository is Phil's choice to spend; the job is
# deliberately bounded (timeout-minutes) and idempotent.
name: e2e

on:
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: e2e-${{ github.ref }}
  cancel-in-progress: true

jobs:
  unit-and-e2e:
    name: build, unit tests, offline checks, vertical-slice e2e
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm

      - name: Install dependencies
        run: npm ci --no-audit --no-fund

      - name: Type-check (server + web)
        run: |
          npx tsc --noEmit --project apps/server
          npx tsc --noEmit --project apps/web

      - name: Unit/integration tests (server)
        working-directory: apps/server
        run: npx vitest run

      # Build MUST run before the offline qualify checks: qualify-candidate.mjs
      # imports the compiled apps/server/dist/catalog.js (review-3 finding
      # R3-1: a fresh runner without dist failed the qualify script).
      - name: Build (server + web)
        run: npm run build

      - name: Offline qualify-candidate regression checks
        run: bash scripts/test-qualify-candidate.sh

      - name: End-to-end vertical slice (startup, auth, apply, traffic, restart, backup/restore, tamper refusal)
        # The first run downloads the official Traefik 3.8.2 artifact and
        # verifies its SHA-256; the script fails if verification fails.
        run: bash scripts/demo-vertical-slice.sh

      - name: Upload server log on failure
        if: failure()
        uses: actions/upload-artifact@v4
        with:
          name: ochotona-e2e-server-log
          path: .demo-state-server.log
          if-no-files-found: ignore

  compose-bundle:
    name: compose bundle (digest-pinned traefik, loopback-only publish)
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 22

      - name: Validate compose file
        working-directory: deploy
        run: docker compose config --quiet

      - name: Build application image
        working-directory: deploy
        run: docker compose build

      - name: Start bundle (digest-pinned traefik image)
        working-directory: deploy
        run: docker compose up -d

      - name: Wait for application health
        working-directory: deploy
        run: |
          for i in $(seq 1 60); do
            if curl -sf http://127.0.0.1:8317/api/health > /dev/null; then
              echo "application healthy"
              exit 0
            fi
            sleep 2
          done
          echo "application did not become healthy" >&2
          docker compose logs
          exit 1

      - name: Verify proxy observed through its API from inside the network
        working-directory: deploy
        run: |
          docker compose exec -T ochotona node -e \
            "fetch('http://traefik:9317/api/overview').then(r=>r.json()).then(j=>{if(!j.http||!j.http.routers){console.error('proxy API overview unexpected');process.exit(1)}console.log('proxy API reachable, routers:',j.http.routers.length)}).catch(e=>{console.error(e);process.exit(1)})"

      - name: Bundle logs on failure
        if: failure()
        working-directory: deploy
        run: docker compose logs

      - name: Tear down
        if: always()
        working-directory: deploy
        run: docker compose down -v --remove-orphans
```
