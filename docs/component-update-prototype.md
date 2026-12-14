# Component-only update prototype — design and verification status

Status: prototype implemented in `takumi/local-vertical-slice`. This is
**not** a production catalog service, and publishing/signing infrastructure
or automatic live updates are explicitly out of scope (per the scoped
development task and docs/updates.md).

## What exists

### Compatibility catalog (`catalog/catalog.json`)

Independently versioned metadata (`catalogVersion`, `revision`) describing
original upstream artifacts:

- exact artifact URL and SHA-256 per platform,
- `status`: `candidate` → `qualified` / `withheld`,
- coupled-component `group` membership,
- application-version constraints (`minAppVersion`/`maxAppVersion`).

The catalog is committed repository metadata for this prototype. In a
production deployment it would be a separately published, authenticated
service; the runtime already consumes it through the same load/validate
boundary (`apps/server/src/catalog.ts`).

### Automated qualification (`scripts/qualify-candidate.mjs`)

For a candidate version:

1. validates the catalog revision containing it, including the **host
   allowlist**: artifact URLs (and the derived upstream checksums URL) must
   point at allowlisted upstream origins — for traefik, `github.com` under
   `traefik/traefik` releases. The allowlist lives in application code, not
   in the catalog, so a tampered catalog cannot rewrite it,
2. downloads the exact referenced artifact (re-checking the origin
   allowlist before downloading),
3. verifies SHA-256 against **both** the catalog and the upstream release's
   published checksums. The digest pair protects the content against
   corruption; the origin allowlist is what stops a tampered catalog that
   points artifact and checksum URLs at attacker hosts — such a catalog
   fails validation instead of passing both checks,
4. runs the binary's own version check,
5. runs a configuration-load smoke test with the real binary,
6. writes `catalog/qualification/<component>-<version>.json` and marks the
   entry `qualified`, or marks it `withheld` with an actionable reason.

A failed qualification withholds the candidate; the working installation and
the catalog remain valid (re-validated after every metadata change). A run
that changes catalog metadata bumps the catalog `revision` (date-stamped
revisions advance within the day, restart at `.1` on a new day) and refreshes
`generatedAt`, so consumers can distinguish catalog identities instead of
seeing changed metadata under the same revision string.

### Component update (`scripts/component-update.mjs`)

With the **application version fixed**, selects and installs a qualified
component version:

- resolves the candidate against status, platform, and app-version
  constraints; refuses with explicit reasons otherwise,
- checks the coupled-component group: all members must be qualified for the
  target version,
- verifies and installs the artifact by exact digest (cached artifacts work
  offline),
- records `components/selection.json` (version, digest, catalog revision,
  app version at selection). The application consumes the selection on its
  next start; its own version never changes as a consequence.

### In-app update lifecycle (application side)

The update flow is no longer script-only. With the application version
fixed, the running application exposes and executes the same qualified-only
lifecycle through its authenticated API (`apps/server/src/updates.ts`):

- **Catalog exposure** (`GET /api/catalog`, mirrored in the web UI):
  components and versions with qualification status (`qualified` /
  `withheld` / `candidate`; versions absent from the catalog are treated as
  unknown), the installed version/digest, constraints and coupled groups.
  Only artifact **digests** are exposed; catalog-controlled URLs are never
  echoed, and downloads remain behind the reviewed origin allowlist +
  default-port pin in `catalog.ts`.
- **Update plan** (`POST /api/updates/plan`): an explicit plan for a
  QUALIFIED candidate only — from→to version, platform, pinned artifact
  digest, catalog revision, app-version constraint check results, and the
  coupled-group members that must move together. Withheld, candidate and
  unknown versions are refused with clear reasons and a **recorded refusal**
  (operations row, `kind=component-update`, `status=refused`) and no side
  effects on the installation. `component`, `version` and `platform` are
  bounded to ≤128 printable-ASCII characters with clear errors.
- **Apply** (`POST /api/updates/apply`): reuses the established
  plan/confirmation pattern — server-side single-use confirm token with
  expiry, no silent apply. The kind is checked **before** the token is
  consumed: a token issued for the other flow (service apply, or the
  reciprocal case) is refused without being burned, so the legitimate flow
  can still use it. Apply re-checks fail-closed against the current
  catalog: candidate still qualified, digest unchanged vs the plan, coupled
  group still consistent, artifact verifiable locally. In process mode the
  managed binary is swapped in place (old process stopped, new one started
  with the same rendered configuration); a throwing swap leaves an honest
  `failed` operations record (the confirm token stays spent — a retry needs
  a fresh plan). In external/digest-pinned container mode the selection is
  recorded for the separately managed proxy. Services and persisted data
  are preserved — no service deletion/recreate, the dynamic configuration
  is not rewritten.
- **Apply status honesty:** the observed version is read from the proxy
  itself (`/api/overview`), never assigned from the plan. `applied` is
  returned only when the proxy reports the target version. Otherwise the
  result is `selected` (external mode: selection recorded, no observed
  evidence the external proxy adopted it — selection is not an update) or
  `failed` (process mode: swap attempted but the observed version differs
  or is unobservable; the component record is flagged `error`). The observed
  value is reported exactly as seen, in every case.
- **Update history** (`GET /api/updates/history`, shown in the web UI):
  plans, refusals and applied/failed outcomes are persisted as operations.
  History entries carry the platform and the observed version exactly as
  recorded, so the UI can show applied vs selected vs failed/refused with
  observed versions and recorded reasons — never the target by assignment.
- **Offline behavior:** the whole flow runs from the committed catalog and
  qualification records; apply prefers the digest-verified local artifact
  cache and reports a missing artifact as unavailable. There is no fallback
  to unqualified artifacts anywhere.

What remains script-only: candidate **qualification**
(`scripts/qualify-candidate.mjs`, double digest verification + real-binary
smoke test) and the demonstration scripts. The in-app lifecycle consumes
qualification outcomes; it does not replace the qualification pipeline.

### Catalog failure behavior

- Invalid or unreadable catalog with a cached revision → the runtime/CLI uses
  the last known-good cached revision and says so explicitly.
- No catalog and no cache → operations are refused; nothing is guessed.
- Withheld candidate → refused with the recorded reason; the running
  installation is untouched.

## Migration-aware recovery path

Backups record installed component versions and digests in the manifest and
in the snapshot itself (operations/update-history rows and component records),
and they capture the on-disk component selection (`docs/local-slice.md`).
The documented recovery sequence after a bad component update:

1. Stop the application.
2. Restore the pre-update backup (`cli.js restore <archive> --yes`), which
   restores database, rendered configuration, and the recorded component
   selection. If the installed component is newer than the backup, restore
   reports the version mismatch explicitly — it does not roll the installed
   component back and does not pretend compatibility.
3. Re-select the previous component version through the update flow if the
   candidate is still qualified (the restored selection alone does not move
   an installed binary).
4. Restart and verify the component record and traffic.

Honest limits: this slice's component (Traefik file provider) has no
destructive data migration, so image-level rollback plus configuration
restore is sufficient **here**. For components with migrations, image
rollback alone is insufficient after a destructive migration; the matching
data/configuration backup is the recovery anchor, and that combined path is
what this prototype exercises. No automatic rollback is claimed.

## Observed verification (development sandbox, 2026-12-14; suite re-run on the current head)

- `qualify-candidate.mjs` run for traefik 3.8.1 and 3.8.2: all checks pass
  with real downloads; digests match catalog **and** upstream checksums;
  records committed under `catalog/qualification/`.
- Synthetic candidate 3.99.0 (nonexistent upstream release): qualification
  fails at download and the entry is withheld with a reason — the failure
  path was exercised, not just designed.
- `component-update.mjs --to 3.99.0` refused with the withheld reason;
  `--to 1.2.3` (absent) refused; catalog outage falls back to the cached
  revision with an explicit note.
- 149 server unit/integration tests pass (plus 5 web api-client smoke tests
  and 14 offline checks in
  `scripts/test-qualify-candidate.sh`), including update-aware backup/restore
  (snapshot contains update-history/component records; restore after a
  simulated update reports the version mismatch explicitly), catalog validation and
  origin-allowlist enforcement,
  resolution/withholding, selection loading, artifact digest
  verification (match, mismatch, and changed-digest cache refusal), and the
  full in-app update lifecycle: catalog exposure shape, qualified-only
  planning, withheld/candidate/unknown refusals with recorded refusal
  entries, coupled-group plan and apply refusals, single-use confirm token
  (stale-token refusal), apply-time candidate-dequalification and
  digest-mismatch refusals, state preservation across an applied update,
  honest failure when the proxy is unobservable after the swap,
  observed-version-based apply honesty (old-version and unobservable
  fixtures never yield "applied"), wrong-kind token non-consumption on both
  endpoints, throwing-swap failed records, request-body length bounds,
  external-mode
  selection recording, and catalog-unavailable/offline behavior — all
  offline via fastify inject with a fixture catalog, no network.

## Not verified here — gaps

- `scripts/demo-component-update.sh` (application running with baseline
  3.8.1, update to 3.8.2, restart, live component record through the API)
  could not be executed in the sandbox: the firewall blocks all inbound
  connections to the sandbox, so the application's HTTP API is unreachable
  even locally. Needed capability: a host where the process can connect to
  its own bound ports. The script is committed and ready to run there.
- Live traffic through the updated proxy: same gap as the vertical slice
  (see docs/local-slice.md).
- Production catalog publishing, signing, trust bootstrap, and automatic
  live updates: not implemented and not authorized.