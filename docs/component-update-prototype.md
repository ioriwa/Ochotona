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
the catalog remain valid (re-validated after every metadata change).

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

### Catalog failure behavior

- Invalid or unreadable catalog with a cached revision → the runtime/CLI uses
  the last known-good cached revision and says so explicitly.
- No catalog and no cache → operations are refused; nothing is guessed.
- Withheld candidate → refused with the recorded reason; the running
  installation is untouched.

## Migration-aware recovery path

Backups already record installed component versions and digests in the
manifest (`docs/local-slice.md`). The documented recovery sequence after a
bad component update:

1. Stop the application.
2. Restore the pre-update backup (`cli.js restore <archive> --yes`), which
   restores database, rendered configuration, and the recorded component
   metadata.
3. Re-select the previous component version (write the previous selection or
   run `component-update.mjs --to <previous>` if it is still qualified).
4. Restart and verify the component record and traffic.

Honest limits: this slice's component (Traefik file provider) has no
destructive data migration, so image-level rollback plus configuration
restore is sufficient **here**. For components with migrations, image
rollback alone is insufficient after a destructive migration; the matching
data/configuration backup is the recovery anchor, and that combined path is
what this prototype exercises. No automatic rollback is claimed.

## Observed verification (development sandbox, 2026-12-14)

- `qualify-candidate.mjs` run for traefik 3.8.1 and 3.8.2: all checks pass
  with real downloads; digests match catalog **and** upstream checksums;
  records committed under `catalog/qualification/`.
- Synthetic candidate 3.99.0 (nonexistent upstream release): qualification
  fails at download and the entry is withheld with a reason — the failure
  path was exercised, not just designed.
- `component-update.mjs --to 3.99.0` refused with the withheld reason;
  `--to 1.2.3` (absent) refused; catalog outage falls back to the cached
  revision with an explicit note.
- 89 server unit/integration tests pass (plus 10 offline checks in
  `scripts/test-qualify-candidate.sh`), including catalog validation and
  origin-allowlist enforcement,
  resolution/withholding, selection loading, and artifact digest
  verification (match, mismatch, and changed-digest cache refusal).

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