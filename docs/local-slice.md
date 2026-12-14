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
remote provider, log archiving, and remote-component emergency reachability.
Local emergency revocation and its recovery path are implemented (see below);
revoking exposure on remote components remains a later milestone in PLAN.md.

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
`OCHOTONA_PROXY_MODE=process|external`, `OCHOTONA_ALLOW_NONLOCAL_BINDS`,
`OCHOTONA_PROXY_CONFIG_DIR` (shared volume in container mode).

**Local-only enforcement (in code, not via DNS naming):** all binds default
to loopback. A non-loopback bind is **refused at startup** unless the
explicit opt-in `OCHOTONA_ALLOW_NONLOCAL_BINDS=1` (or `true`) is set. With
the opt-in, non-loopback binds are accepted but honestly labeled: a startup
warning per bind, `localOnly: false` plus the offending binds in
`GET /api/state`, and a "non-local binds configured" indicator in the web
UI. A bind address is still not the whole exposure boundary — actual
exposure also depends on published ports and host firewalling, and
publishing beyond loopback remains a separate, deliberate decision.

### Container mode (Compose bundle)

```bash
docker compose -f deploy/docker-compose.yml up -d
# UI published on 127.0.0.1:8317; proxy on 127.0.0.1:8080.
```

Inside the bundle, the ochotona service renders the proxy configuration with
`OCHOTONA_PROXY_BIND=0.0.0.0`, because the traefik container must listen on
an address reachable from the container network. Host exposure stays
loopback-only through the `127.0.0.1` port mappings. The bundle sets the
explicit opt-in `OCHOTONA_ALLOW_NONLOCAL_BINDS=1`, so startup accepts the
intentional non-loopback container binds — and reports the installation as
non-local in the status API and UI; the startup warning is expected in this
configuration. Removing the opt-in makes startup refuse those binds.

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
  a local DNS server, the router/UniFi DNS (manual entries only — see the
  checklist below), or `/etc/hosts` entries for single-machine tests.
  Ochotona does not modify routers or DNS implicitly.
- **Local-only access is enforced by the loopback binds and the explicit
  refusal of public/remote reachability in code — not by the DNS name.**
  A resolvable name grants nothing by itself; the name is routing
  convenience, never an access-control mechanism.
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

### Supported local DNS setups (checklist)

PLAN.md milestone 3 asks for a verified supported local DNS setup; this is
the evaluation, documentation-only — Ochotona performs no DNS or router
configuration itself.

1. **`/etc/hosts` (single machine, few services)** — add one line per
   service: `127.0.0.1 <name>.ochotona.local` (or the proxy host's address).
   Works offline, no extra software. No wildcards; manual per name.
2. **Self-managed DNS resolver (recommended for a homelab)** — run dnsmasq,
   Unbound, or similar on the network and add a zone/wildcard for
   `ochotona.local` pointing at the proxy host. Works offline for all
   services; you control records; nothing Ochotona-side changes.
3. **Router/UniFi DNS** — manual static entries are possible. Automation via
   the UniFi API has **not** been evaluated against a tested UniFi OS version
   and API revision; until such verification exists it counts as an
   unsupported-case outcome (a clear "not supported here", per PLAN.md), not
   a silent gap.

Known limitations, stated honestly:

- The suffix `ochotona.local` is fixed in this slice (not configurable).
  `.local` collides with mDNS/Bonjour/Avahi on some networks; if resolution
  is flaky there, that is a known limitation of the fixed suffix.
- HTTPS for local names still requires your own CA/certificates (expert
  path); no issuance is automated.
- DNS resolution is naming only. Removing all DNS entries does not change
  what Ochotona enforces: binds stay loopback unless explicitly opted in.

## Backup and restore

```bash
node apps/server/dist/cli.js backup [--out file.tar.gz]
node apps/server/dist/cli.js restore file.tar.gz --yes
```

The backup contains a consistent SQLite snapshot (`VACUUM INTO` — including
the services, the operations/update-history rows and the component records),
the rendered static/dynamic proxy configuration, the on-disk component
selection, and a manifest binding application version, schema version,
component versions/digests, and per-file SHA-256 digests. Restore validates
all digests, refuses archives from a newer schema, and refuses restoring over
a live database with a newer schema.

**Update-aware restore reporting:** a restore never moves installed component
binaries — backups contain configuration and records, not artifacts. When the
live installation differs from the backup, restore reports it explicitly
instead of pretending compatibility: installed component newer/older than the
backup's recorded version, digest mismatch at the same version, components
absent from the backup, or a live selection the backup does not record. No
automatic rollback across migrations is performed or claimed; to move a
component version, use the update flow after restoring. The restored state
includes which services were applied, so a restore does not silently
resurrect removed access beyond what the backup itself contains — but an
**old** backup can reintroduce services deleted after it was taken; review
the plan after restoring and before applying. Restart the application after a
restore.

Restoring a backup taken **before** an emergency revocation does not silently
un-revoke: live revocations are carried forward into the restored database,
the revoked routers stay out of the re-rendered configuration, and the restore
report lists every carried-forward revocation as an explicit warning
(re-exposure still requires the recovery flow below).

## Emergency revocation and recovery (runbook)

Local scope only: this removes a service's routing from the managed local
proxy. It does **not** revoke exposure on remote components (provider
adapters); that remains a later milestone.

**Revoke immediately** (emergency actions skip the plan/confirm round-trip on
purpose; the intent flag is explicit and distinct from normal delete):

```bash
curl -sS -b "$COOKIE" -X POST http://127.0.0.1:8317/api/services/<id>/revoke \
  -H 'content-type: application/json' -d '{"emergency": true}'
```

What happens, in order: the service is marked revoked (durable desired state),
its router is removed from the rendered dynamic configuration (atomic write),
and the proxy is then **observed** — the response reports a per-service
outcome:

- `succeeded` — the proxy API confirmed the router is no longer enabled.
- `pending` — the proxy API was unreachable; the removal is persisted but not
  observed. Never reported as revoked-in-proxy.
- `failed` — the proxy API is reachable but still serves the router.

A partially confirmed revocation returns HTTP 502 with the honest per-service
records; the operation row keeps them for audit. Multiple services can be
revoked in one operation via `serviceIds` (must include the path id); each
service gets its own observed outcome.

**Recover** (explicit confirmation required; recovery alone re-exposes
nothing):

```bash
curl -sS -b "$COOKIE" -X POST http://127.0.0.1:8317/api/services/<id>/recover \
  -H 'content-type: application/json' -d '{"confirm": true}'
```

Recovery clears the revoked marker and returns the service to `draft`. The
service reappears in the next plan as an access-expanding change; re-exposure
happens only through the normal plan → confirm-token → apply flow with the
observed proxy state. There is no silent re-exposure path.

**Audit:** `GET /api/revoke-history` lists revocation and recovery operations
with timestamps, per-service observed outcomes, and errors.

## Verification status (honest separation)

### Observed in the development sandbox (2026-12-14; suite re-run 2026-12-15 on the current head)

- 166 server unit/integration tests pass (`npx vitest run` in `apps/server`),
  5 web api-client smoke tests pass (`npx vitest run` in `apps/web`),
  plus 14 offline checks in `scripts/test-qualify-candidate.sh`:
  renderer, spec validation incl. reachability refusal, bare-hostname
  enforcement and the ASCII-label hostname charset (NUL, zero-width and
  non-ASCII rejection, empty labels, hyphen/underscore rules, hostname
  length limits, dotted-quad octet validation and leading-zero-octet
  rejection), raw-text URL
  authority validation before URL parsing (parser-divergence guards),
  delete→recreate name reuse incl. v1→v2 migration, plan
  semantics, single-use/expired/stale-token refusals, unobserved-apply
  failure path, backup/restore round-trip (incl. state identity and the
  captured update-history/component records/selection), tampered/stale/
  newer/foreign archive refusal, update-aware restore mismatch reporting,
  local-only bind enforcement (loopback defaults, refusal without opt-in,
  opt-in accepted-with-warning-and-flag, state-API exposure and rendered
  static config per mode), API authentication and negative cases, and the
  in-app component-update lifecycle (catalog exposure,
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
- **Emergency revocation against a live proxy process**: the revoke/recovery
  flow is implemented and covered by offline tests with an injected fixture
  proxy (observed-confirmation semantics, partial failures, recovery
  confirmation, restore carry-forward). The removal has not been exercised
  against the real Traefik process with live traffic, for the same sandbox
  reasons as above; the runbook above describes the intended operation.

These gaps are environment-imposed, not optional extras. Nothing above the
"Observed" list should be treated as working until the demo script has been
run successfully on a suitable host.