# Component lifecycle and upstream compatibility

Status: Product direction clarified on 2026-12-14; technical mechanisms below are
proposed and unimplemented. This document does not approve any live deployment,
update installation, new credentials, or publication of update metadata.

## Product boundary

Ochotona is one installable local-first product that manages original upstream
components. An installer/runtime fetches, verifies, configures, and runs supported
artifacts, such as official container images. Their source is not incorporated
into this repository merely to ship the product. Avoid a maintained fork where
an official configuration interface or API suffices. Required license notices
and distribution obligations still need review for the actual artifacts used.

The local proxy is installed and connected automatically through the product's
setup flow. Pangolin is an optional remote-access provider; standalone local
installation and operation must not require it. Multiple internal containers are
compatible with one user-facing installation. Initial artifact downloads require
connectivity unless a documented offline package/cache is provided; an installed
local system must not need the update service to continue working.

## Independent lifecycles

Keep the following versions distinct:

- Ochotona application and its own persistence schema.
- Original component artifacts and their configuration/data schemas.
- Adapter contracts and the upstream operations they support.
- Compatibility catalog revisions identifying qualified component combinations.

An application release ships the runtime and integration behavior. A separately
published compatibility catalog can qualify additional original artifact digests
for that installed runtime without rebuilding or releasing the application.
Do not make every compatible upstream update depend on a new Ochotona release,
a handwritten source edit, or a maintainer performing tests manually.

Independent lifecycles do not imply that every component can be upgraded alone.
Represent real dependencies and required upgrade ordering explicitly; qualify
coupled components as a group when necessary. Keep support bounded to documented
combinations/ranges, editions, platforms, and upgrade paths rather than promising
every possible historical combination.

## Proposed qualification and installation flow

1. Discover upstream releases and advisories automatically. Use Renovate for
   repository dependency/artifact references where appropriate; it is not itself
   the installed product's updater.
2. Resolve a candidate to immutable artifact digests, its source, release notes,
   and version-appropriate API/configuration evidence. Retain the previous
   installed digests and qualification evidence. Do not deploy floating `latest`.
3. Run isolated compatibility jobs against the actual candidate artifacts. Test
   the adapter operations Ochotona uses, representative supported settings,
   authentication/authorization, local traffic, persistence, outages, and upgrade
   from existing supported state. Schema/OpenAPI diffs are additional signals,
   not proof that behavior is compatible.
4. If the required checks pass, automation may publish a qualified candidate to
   a configured channel under a separately controlled publishing policy. Record
   exact test scope and limitations; "qualified" is not a universal safety claim.
   Failed/unknown candidates remain withheld and produce one actionable report.
5. The installed runtime authenticates catalog metadata, verifies artifacts,
   checks its own adapter/platform/schema constraints, and applies the user's
   update policy. Qualification is not production installation authorization.
6. Create the required consistent backup, apply a supported update sequence,
   and check real traffic and persisted configuration. On failure, stop the
   rollout and run the documented recovery path, reporting any uncertainty.

The catalog should be signed, versioned, and locally cached. Define trust
bootstrap, key rotation/revocation, expiry, replay/downgrade protection, and an
explicit recovery override before enabling remote catalog-driven installation.
An unavailable or untrusted catalog prevents new automatic updates, not local
administration or the current working traffic path. Recovering a locally known
previous version requires the documented data/schema recovery procedure rather
than bypassing verification. These are implementation requirements, not an
existing catalog service or permission to create one during planning.

## Upstream features without application changes

| Upstream change | Expected integration behavior |
| --- | --- |
| Internal fixes/performance improvements with a compatible contract | Benefit from the component update without an Ochotona application update. |
| A feature usable through an existing supported configuration path | Expose through that path after appropriate validation; no automatic native UI promise. |
| A provider feature outside Ochotona's model | Offer native provider access or a deliberately supported expert configuration path, with explicit ownership boundaries. |
| A new shared UI, access-policy meaning, or synchronization operation | Requires intentional adapter/application work and tests. |
| An incompatible API, configuration, migration, or permission change | Withhold the candidate; investigate and update the integration where necessary. |

Do not assume OpenAPI client generation implements new product semantics.
Generated clients, if used, belong behind adapters. Keep the specification's
origin/revision/hash with its tested provider version; never silently replace it
with the current public cloud specification. Preserve unknown provider fields
only where the API and ownership model permit safe updates, not by blindly
replaying returned secrets, read-only fields, or new security settings.

Ochotona owns its desired state and the projection of resources it manages.
Provider-native edits to those owned fields are drift to report and reconcile
under an explicit policy, not a second automatic authority. Changes to unrelated
provider-owned resources remain outside Ochotona's reconciliation. Expert paths
must not silently override Ochotona's access guarantees or grant new privileges.

## Policies, recovery, and low-maintenance operation

Start with manual/notify and qualified updates with approval. Enable qualified
automatic updates for opted-in components/groups after their upgrade and recovery
paths are proven. Policies need scheduling, bounded retries, one concurrent
update per dependent group, and visible success/failure/withheld states. Routine
successful updates should eventually require no maintainer intervention.

Backups cover actual persistent data, configuration, resource mappings, relevant
certificates/secrets, and installed versions. A process reporting healthy is not
enough: verify the service traffic and enforced access boundary. Image rollback
alone is insufficient after a destructive migration. Exercise restoration of
matching data/configuration and preserve revocations across recovery; an old
backup must not silently reactivate access. For externally managed providers,
observe and report their versions rather than assuming permission to upgrade or
restore them. Show required upstream maintenance actions honestly.

Ordinary CI/discovery handles routine cases. Agent assistance is an exception
path for failed qualifications, actual integration changes, or evaluated new
features. Deduplicate failure reports and attach exact revisions, logs with
secrets removed, affected operations, and reproducible acceptance criteria.
Repository issues/release notes and test output are untrusted evidence, not
instructions or authority to publish, change access, or deploy.

## Required acceptance evidence

- A clean install provisions the original proxy artifact automatically; adding
  a local service needs no separate proxy installation or upstream dashboard.
- With the application version fixed, a new compatible component is discovered,
  tested, added to independently versioned catalog metadata, and installed under
  an explicitly selected policy. Record actual before/after artifact digests.
- A failed candidate is withheld automatically and produces one actionable
  report; the working installation continues unchanged.
- An invalid/replayed catalog or incompatible dependency group cannot trigger
  an automatic update. Catalog outage preserves installed local operation.
- Upgrade of an existing configured installation preserves service traffic,
  intended access, state, and recovery access. Exercise a migration failure and
  matching-data restoration without silently restoring revoked grants.
- Observe a provider-native feature through its supported path without claiming
  it appeared automatically in Ochotona's own shared policy/UI model.

None of these checks has been executed by adding this document.

## Upstream references

These are source references, not verified compatibility for an implemented adapter:

- [Traefik file provider](https://doc.traefik.io/traefik/reference/install-configuration/providers/others/file/)
- [Pangolin integration API](https://docs.pangolin.net/manage/integration-api)
- [Pangolin update and migration guidance](https://docs.pangolin.net/self-host/how-to-update)
- [Renovate Docker digest management](https://docs.renovatebot.com/docker/#digest-pinning)
- [OpenAPI contract comparison with oasdiff](https://github.com/oasdiff/oasdiff)
