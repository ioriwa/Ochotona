# Local vertical slice — runbook and verification status

Status: implemented in `takumi/local-vertical-slice` on top of the PR #7
planning baseline (commit `5a22f73`). This document describes what exists,
how to run it, and — explicitly — what has and has not been verified.

## What this slice is

One installation with one web UI that manages a local reverse proxy built
from the **original official Traefik artifact** (downloaded and SHA-256
verified; never vendored or forked):

- Create/list/edit/delete a local service through the web UI or API.
- Edits become **desired state**; an explicit **plan** lists changes and flags
  access-expanding ones; **apply** requires a single-use confirmation token;
  **applied** is recorded only after the proxy itself was observed reporting
  the expected state — never on assignment.
- State persists in SQLite across restarts; rendered proxy configuration is
  written atomically to the Traefik file-provider directory.
- Backup (database snapshot + rendered config + manifest with digests) and
  restore that refuses tampered, stale-schema, or foreign archives.
- Local administrator password as the recovery path — no external identity
  provider is required.
- Unsupported reachability (`public`, `remote`) is **refused explicitly**,
  never silently dropped.

Not in this slice: DNS automation, TLS certificate issuance, Pangolin or any
remote provider, log archiving, and emergency isolation. These are later
milestones in PLAN.md.

Component updates are covered by an in-app lifecycle (catalog exposure,
plan → confirm → apply with observed result) on top of this slice; see
[component-update-prototype.md](component-update-prototype.md) for what runs
in the application versus what remains script-only.

## Running it

### Process mode (single host, no container runtime required)

```bash
npm install
npm run build
OCHOTONA_STATE_DIR=./.ochotona node apps/server/dist/index.js
# UI: http://127.0.0.1:8317  (first start downloads and verifies Traefik;
# the download needs connectivity, later starts work from the verified cache)
```

Environment variables: `OCHOTONA_STATE_DIR`, `OCHOTONA_UI_BIND/PORT`,
`OCHOTONA_PROXY_BIND/PORT`, `OCHOTONA_PROXY_API_BIND/PORT`,
`OCHOTONA_PROXY_MODE=process|external`,
`OCHOTONA_PROXY_CONFIG_DIR` (shared volume in container mode).

All binds default to loopback. A non-loopback bind is flagged with an
explicit startup warning; it is not an enforcement boundary by itself —
actual exposure also depends on published ports and host firewalling, and
publishing beyond loopback is a separate, deliberate decision.

### Container mode (Compose bundle)

```bash
docker compose -f deploy/docker-compose.yml up -d
# UI published on 127.0.0.1:8317; proxy on 127.0.0.1:8080.
```

Inside the bundle, the ochotona service renders the proxy configuration with
`OCHOTONA_PROXY_BIND=0.0.0.0`, because the traefik container must listen on
an address reachable from the container network. Host exposure stays
loopback-only through the `127.0.0.1` port mappings; the startup warning
about a non-loopback bind is expected in this configuration.

The compose bundle pins the official Traefik image by digest. That digest was
read from the Docker Hub API and **not pulled or verified** in the development
sandbox (no container runtime available there); verify it on a host with a
Docker daemon before treating it as installation evidence.

### Automated demonstration

```bash
bash scripts/demo-vertical-slice.sh
```

Exercises setup/auth, service lifecycle, plan/confirm/apply (including token
replay and invalid-token refusals), Host-rule traffic, restart persistence,
backup → data loss → restore → traffic recovery, and tampered-backup refusal.
All fixtures are synthetic. Requires loopback connectivity.

## Local DNS and HTTPS prerequisites (explicit)

- Services are routed by `Host: <name>.ochotona.local`. `.local` is not
  resolvable by default; users must map names through a path they control:
  a local DNS server, the router/UniFi DNS (later milestone), or `/etc/hosts`
  entries for single-machine tests. Ochotona does not modify routers or DNS
  implicitly.
- The slice proxies **HTTP only** on the client side. HTTPS for local names
  requires certificates: either the user's own CA/certificates placed behind
  the proxy (expert path), or a later milestone's documented issuance path.
  Ochotona does not auto-issue certificates in this slice.
- **Offline limits:** local management, persisted configuration, and the
  configured local traffic path keep working without internet. Name
  resolution via a local resolver keeps working. Certificate issuance/renewal
  from public ACME providers, remote identity login, and any external provider
  operation do **not** work offline. The first component download needs
  connectivity; installed artifacts run from the verified cache.

## Backup and restore

```bash
node apps/server/dist/cli.js backup [--out file.tar.gz]
node apps/server/dist/cli.js restore file.tar.gz --yes
```

The backup contains a consistent SQLite snapshot (`VACUUM INTO`), the
rendered static/dynamic proxy configuration, and a manifest binding
application version, schema version, component versions/digests, and per-file
SHA-256 digests. Restore validates all digests, refuses archives from a newer
schema, and refuses restoring over a live database with a newer schema. The
restored state includes which services were applied, so a restore does not
silently resurrect removed access beyond what the backup itself contains —
but an **old** backup can reintroduce services deleted after it was taken;
review the plan after restoring and before applying. Restart the application
after a restore.

## Verification status (honest separation)

### Observed in the development sandbox (2026-12-14)

- 114 server unit/integration tests pass (`npx vitest run` in `apps/server`),
  plus 14 offline checks in `scripts/test-qualify-candidate.sh`:
  renderer, spec validation incl. reachability refusal, bare-hostname
  enforcement and the ASCII-label hostname charset (NUL, zero-width and
  non-ASCII rejection, empty labels, hyphen/underscore rules, hostname
  length limits, dotted-quad octet validation and leading-zero-octet
  rejection), raw-text URL
  authority validation before URL parsing (parser-divergence guards),
  delete→recreate name reuse incl. v1→v2 migration, plan
  semantics, single-use/expired/stale-token refusals, unobserved-apply
  failure path, backup/restore round-trip, tampered/stale/newer/foreign
  archive refusal, bind-warning behavior, API authentication and negative
  cases, and the in-app component-update lifecycle (catalog exposure,
  qualified-only planning, recorded refusals, single-use confirm tokens,
  fail-closed apply re-checks, state preservation, update history, and
  observation-based apply honesty (no "applied" without the proxy itself
  reporting the target version), wrong-kind token non-consumption,
  failed-swap record honesty, and request-body length bounds).
- `tsc --noEmit` clean; `npm run build` produces server and UI bundles.
- Official Traefik 3.8.2 artifact downloaded and SHA-256 verified against the
  upstream release checksums
  (`f2e544f0d445b084085cedde63385810ad28713edecbc6f37969bceb7f407b34`),
  binary executes.
- The generated static+dynamic configuration is loaded by the **real Traefik
  3.8.2 binary** with zero configuration errors; the file provider registers
  the expected router and load-balancer server (DEBUG log evidence).

### Not verified here — exact gaps

- **Live request traffic** through the proxy: the development sandbox firewall
  blocks all inbound connections to the sandbox itself (loopback, private and
  public interfaces; only outbound public HTTPS is permitted). Requests could
  not be sent to any locally bound service. The traffic path is implemented
  and configuration-validated, but end-to-end request/response behavior is
  **untested** and must be exercised on a host with normal loopback
  networking via `scripts/demo-vertical-slice.sh`.
  Needed capability: a host or container network namespace where the test
  process can connect to its own bound ports.
- **Compose/container installation path**: no Docker daemon in the sandbox.
  Dockerfile and compose file are provided but unbuilt and unrun.
- **Restart persistence with a live proxy process**: partially observed
  (application restart logic and configuration files on disk), but the full
  restart+traffic sequence is part of the untested demo above.
- **DNS/HTTPS behavior**: prerequisites documented; no DNS server or
  certificate flow is implemented, so nothing is claimed.

These gaps are environment-imposed, not optional extras. Nothing above the
"Observed" list should be treated as working until the demo script has been
run successfully on a suitable host.