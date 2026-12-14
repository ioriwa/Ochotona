# Development plan

Status: Proposed sequence; product requirements are in [docs/product.md](docs/product.md).
This plan replaces an experiment-first sequence with a path to an integrated
local product. It is not a claim that the milestones already work.

## Product and update direction

Ochotona installs, configures, connects, observes, and updates original upstream
components through a shared product workflow. Run their official artifacts as
separate components; do not copy Traefik or Pangolin source into this repository
or maintain a fork merely to package them. Pangolin remains optional, and the
local reverse proxy is provisioned automatically rather than installed manually
by the user.

Component releases and Ochotona application releases have independent lifecycles.
A compatible upstream release must be testable, approved for an update channel,
and installable without a new Ochotona application release or routine manual
source edits. Automate candidate discovery, compatibility checks, and update
metadata publication; involve a maintainer when checks fail or integration
behavior must change. This does not claim that arbitrary new upstream features
can automatically become native Ochotona UI or policy features.

See [component lifecycle and upstream compatibility](docs/updates.md) for the
architecture, feature boundaries, release flow, and acceptance tests. The agreed
direction does not select a concrete application stack or updater implementation.

## 1. Agree the implementation baseline

Evaluate the earlier stack candidates: TypeScript/Fastify, React/Vite,
SQLite/Drizzle, a bundled Traefik, and Compose packaging. Record concrete choices
and alternatives before adopting them. Define the service model, local identity
and recovery path, persistence, managed-component boundary, independent component
versioning, and initial threat model. Inspect exact upstream capabilities before
promising integrations. Keep baseline experiments small and tie each to an
implementation decision; further planning-only PRs are not the deliverable.

Acceptance: a reviewed baseline that supports one installation, web-based
administration, and local operation without Pangolin. No decision may turn local
use into a requirement to manually assemble several independently managed tools.

## 2. Deliver an installable local vertical slice

Build the minimal UI and backend to create, list, edit, and remove a service.
Persist its configuration. Include a managed local reverse proxy in the supported
installation, with explicit preview/confirmation and observed apply results.
Fetch and run the original proxy artifact through the selected packaging runtime;
record the installed version/digest and persistent-state locations. The user must
not have to install or configure that proxy separately.

Acceptance: from a clean supported environment, install one package, add a local
service through the UI, configure the documented local-name/HTTPS prerequisites,
reach the service through the proxy, restart the package, and confirm state is
retained. Test an internet outage and document what DNS, TLS, and identity still
require. No VPS, Pangolin, or NetBird prerequisite.
Include a consistent backup and demonstrated restore of the slice's persisted
state before treating the first installed environment as upgradeable.

## 3. Complete the local lifecycle and DNS path

Provide per-component discovery, update, migration, backup/restore, health, and
failure reporting behind one product workflow. Prototype an independently
published compatibility catalog, with authenticated metadata, exact artifact
digests, support constraints, and offline caching. A catalog update must not
require a new Ochotona application build. Treat tightly coupled components as
an explicitly tested update group rather than upgrading every image independently.

Use automated release discovery (Renovate where applicable) and isolated tests
to qualify candidates. Test upgrade from existing persisted state as well as a
fresh install. Routine successful qualifications should not require handwritten
source changes or manual per-version testing. Catalog publishing, its trust
bootstrap, and production installation are separate operations and permissions.

Verify a supported local DNS setup; evaluate UniFi automation against a tested
API/version and provide a clear unsupported-case outcome.

Acceptance: keep the Ochotona application version fixed, discover and qualify a
new proxy candidate, update it through the product workflow, and verify real
traffic, preserved state, and authorization behavior. An incompatible candidate
must be withheld without stopping the working installation. Restore a backup,
exercise an unsuccessful update/apply, and verify there is no unintended access
expansion. An update-service outage must not prevent local operation or recovery.
Local-only access must be enforced, not inferred from a DNS name. State external
DNS dependencies explicitly. Do not claim automatic rollback across migrations
without testing restoration of the matching data and configuration.

## 4. Add optional Pangolin connectivity

Implement the first remote-access adapter with capability discovery, ownership
mapping, plan/confirmation, observed outcomes, and a guided connection flow.
Keep required VPS/domain/account setup explicit.

Use the official integration API rather than provider database writes or copied
server internals. Qualify new compatible provider releases through the same
automated process without requiring a new Ochotona application release. Record
edition, authentication/permissions, API specification provenance, and tested
operations; a moving public OpenAPI document is not a versioned compatibility
guarantee. Adapt the integration only when the contract or intended behavior
actually changes.

The local controller remains the sole desired-state authority; remote systems
acknowledge versioned projections. Include deletion handling, stale revision
rejection, partial failure, and restore/replacement behavior from
[the failure-test matrix](docs/synchronization.md). Do not build bidirectional
synchronization between two independently writable provider databases.

Acceptance: local use still works without the adapter; remote outages show
pending/error states; reconnection safely reconciles approved changes without
duplicate resources or silent public exposure. Verify restrictions against the
specific Pangolin edition and revision supported.
Also test that an upstream behavior improvement is usable after a component-only
update while the Ochotona application remains unchanged. Distinguish features
usable in the native provider UI or a supported expert configuration path from
features explicitly integrated into Ochotona's own model and interface.

## 5. Extend after validated local and remote workflows

Add richer access policies, logging, emergency controls, and a later NetBird
adapter based on actual requirements. Show which emergency revocations succeeded
and which could not reach a remote component. Add further providers only after
proving the capability model handles differences safely. Remote log delivery needs durable
buffering and explicit retention/loss reporting; local archives must remain
available during outages. Provider feature support and remote resource
requirements must be measured, not inferred from historical recommendations.

Expand update policies from manual/notify to qualified automatic updates after
the corresponding backup, migration, health, and recovery paths are proven.
The intended steady state is automated routine maintenance with bounded
exception handling, not a maintainer manually approving every successful release.

Acceptance: provider substitution does not require rewriting the core service
model or the UI; unsupported protections fail explicitly. Backups and recovery
cover the integrated product, not just a generated config file.

## Existing exploratory work

The Pangolin research, policy spike, and open ADRs are supporting evidence, not
an accepted application stack or a delivered product. Keep useful tests and
findings; do not make further policy-only iterations the default substitute for
the integrated vertical slice. Revisit any file-only source-of-truth assumption
against the web UI and local persistence requirements.

An accepted plan does not itself authorize deployment, merging, code copying,
automatic installation, or changing infrastructure. Development resumes only
when Phil explicitly requests it.
