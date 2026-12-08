# Proposed architecture

Status: Proposed technical design supporting the agreed product requirements.
See [product.md](product.md) for the user-facing contract.

## Product boundary

The local Ochotona distribution contains the web UI, application backend, local
persistence, and a managed reverse proxy. It exposes one coherent setup and
administration flow. A Compose bundle is one packaging candidate; it is not yet
implemented or selected. Internal service boundaries are implementation details,
not extra products the user must assemble.

The control component handles configuration and orchestration. The bundled
proxy handles service traffic. Reusing an established proxy allows that traffic
path to remain separate from application requests without making the proxy a
separate manual installation. A local DNS server need not be bundled by default;
local naming and optional DNS-provider integration still need an explicit setup
path. No undocumented DNS capability is assumed.

## Local state and web UI

Ochotona owns a local, provider-independent model for services, desired access,
observed state, pending changes, and operation history. The UI edits that model
through the backend. A local database is compatible with local-first operation.
File import/export and version-controlled configuration may be useful additions;
users need not hand-author files for normal administration.

SQLite with Drizzle is an earlier candidate, not an accepted decision. Persistence
must cover migrations, backup/restore, concurrent updates, secret references,
and remote-resource mappings. Choosing files would still require schema and
migration handling. The open source-of-truth proposal must not prohibit a
local database before those trade-offs are evaluated.

## Managed components and adapters

An internal adapter translates the desired model into the bundled proxy's
configuration. Optional adapters connect to DNS and remote-access providers.
An adapter interface is a code boundary, not a requirement to install each
backend manually.

Each adapter reports supported capabilities and the upstream versions verified.
It must reject unsupported safety requirements, distinguish planned from applied
state, and preserve the mapping to resources it owns. The exact interfaces and
which components can be bundled depend on technical and license validation.

Pangolin and later NetBird provide optional remote connectivity. They do not own
Ochotona's primary local configuration. Where remote infrastructure is required,
its connection and lifecycle boundary must be visible in the shared setup flow.

## Change flow

1. Save a user edit as desired local state.
2. Validate it against the model and selected component capabilities.
3. Generate an explicit plan showing access expansion, removal, and unsupported
   or unavailable operations.
4. Obtain confirmation for access-changing operations.
5. Apply through the appropriate managed component or provider adapter.
6. Observe the result and record success, pending work, or failure accurately.

Desired state, a rendered projection, and actual enforced state are distinct.
Do not treat the exploratory policy spike's allow-list as an enforcement proof.
Retry policy must distinguish safe reconciliation from an ambiguous repeated
side effect. Reconnecting to a provider must not silently publish stale pending
changes whose approval or context is no longer valid.

## Failure and lifecycle boundaries

Local configuration and local traffic must not depend on a remote control server.
A remote outage affects the corresponding remote operations, not the whole UI.
Availability of DNS, TLS renewal, and identity must be tested separately; local
persistence alone does not establish full offline operation.

The package needs coordinated component versions, health checks, persistent data,
upgrade/migration handling, and a tested backup/restore path. Details such as
non-root execution, local control-socket access, secrets, and network exposure
must be designed and reviewed before shipping an installer. No particular
network exposure is authorized by this document.

## Reuse strategy

Keep Ochotona an independent product. Integrate established proxy/VPN/identity
components and consider selected upstream libraries or code where they fit.
Before copying any particular source, review its exact license and dependencies,
retain required notices, and record its upstream revision and modifications.
This document neither selects a project license nor approves wholesale copying
or a full Pangolin fork.
