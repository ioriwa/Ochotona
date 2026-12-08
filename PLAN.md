# Development plan

Status: Proposed sequence; product requirements are in [docs/product.md](docs/product.md).
This plan replaces an experiment-first sequence with a path to an integrated
local product. It is not a claim that the milestones already work.

## 1. Agree the implementation baseline

Evaluate the earlier stack candidates: TypeScript/Fastify, React/Vite,
SQLite/Drizzle, a bundled Traefik, and Compose packaging. Record concrete choices
and alternatives before adopting them. Define the service model, local identity
and recovery path, persistence, managed-component boundary, and initial threat
model. Inspect exact upstream capabilities before promising integrations.

Acceptance: a reviewed baseline that supports one installation, web-based
administration, and local operation without Pangolin. No decision may turn local
use into a requirement to manually assemble several independently managed tools.

## 2. Deliver an installable local vertical slice

Build the minimal UI and backend to create, list, edit, and remove a service.
Persist its configuration. Include a managed local reverse proxy in the supported
package, with explicit preview/confirmation and observed apply results.

Acceptance: from a clean supported environment, install one package, add a local
service through the UI, configure the documented local-name/HTTPS prerequisites,
reach the service through the proxy, restart the package, and confirm state is
retained. Test an internet outage and document what DNS, TLS, and identity still
require. No VPS, Pangolin, or NetBird prerequisite.

## 3. Complete the local lifecycle and DNS path

Provide coordinated update, migration, backup/restore, health, and failure
reporting. Verify a supported local DNS setup; evaluate UniFi automation against
a pinned supported API/version and provide a clear unsupported-case outcome.

Acceptance: restore a backup, exercise an unsuccessful update/apply, and verify
there is no unintended access expansion. Local-only access must be enforced,
not inferred from a DNS name. State external DNS dependencies explicitly.

## 4. Add optional Pangolin connectivity

Implement the first remote-access adapter with capability discovery, ownership
mapping, plan/confirmation, observed outcomes, and a guided connection flow.
Keep required VPS/domain/account setup explicit.

The local controller remains the sole desired-state authority; remote systems
acknowledge versioned projections. Include deletion handling, stale revision
rejection, partial failure, and restore/replacement behavior from
[the failure-test matrix](docs/synchronization.md). Do not build bidirectional
synchronization between two independently writable provider databases.

Acceptance: local use still works without the adapter; remote outages show
pending/error states; reconnection safely reconciles approved changes without
duplicate resources or silent public exposure. Verify restrictions against the
specific Pangolin edition and revision supported.

## 5. Extend after validated local and remote workflows

Add richer access policies, logging, emergency controls, and a later NetBird
adapter based on actual requirements. Show which emergency revocations succeeded
and which could not reach a remote component. Add further providers only after
proving the capability model handles differences safely. Remote log delivery needs durable
buffering and explicit retention/loss reporting; local archives must remain
available during outages. Provider feature support and remote resource
requirements must be measured, not inferred from historical recommendations.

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
