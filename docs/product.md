# Product requirements

Status: Product direction clarified by Phil on 2026-12-08; implementation pending.

## User experience

Ochotona is one installable product with one primary web interface. Adding a local
service must not require a separate installation or manual configuration of a
reverse proxy. The supported package includes and manages that component.
Multiple containers or processes are acceptable behind the shared product
workflow. A single executable is not a requirement.

The user registers a service once, selects its intended reachability, reviews the
planned changes, and sees the observed outcome. Provider-specific options are
shown when necessary; unsupported protections are never silently dropped.

## Standalone local mode

A complete local mode works without Pangolin, NetBird, a VPS, or a cloud account:

- Create, edit, and inspect service definitions in Ochotona's web UI.
- Persist configuration on local storage and retain it across restarts.
- Route local requests through the included reverse proxy.
- Set up local names and HTTPS through an explicit, documented path.
- Continue local administration and the configured local traffic path during an
  internet outage, within the documented dependencies of DNS, certificates,
  identity, and the host network.

Offline use does not mean all certificate issuance, remote identity login, or
external provider changes work without connectivity. Initial setup must identify
such dependencies. A supported local access/recovery path must not depend solely
on an external identity provider.

Local-only is an enforced reachability requirement, not just a local DNS name.
The product must explain the actual network boundary and refuse a requested
protection it cannot enforce. Never modify router forwarding or publish a
service implicitly.

## Optional external mode

Pangolin is the first intended remote-access integration; NetBird is a later
candidate. The core resource model must remain meaningful without either one.
A selected mode may require separately provisioned remote infrastructure,
accounts, domains, or credentials. An integrated setup flow should explain and,
where supported, assist with those requirements. Automatic VPS provisioning is
not an existing capability or a settled requirement for the first release.

Remote changes need an explicit preview and confirmation. A provider outage must
not block unrelated local work. Pending operations remain visible and cannot be
reported as applied until verified. A local emergency action cannot guarantee
revocation on an unreachable remote server; show that uncertainty explicitly.

## Local authority and replaceable remote execution

The local controller is the single authority for desired configuration. A remote
edge/provider executes the approved projection and reports observed results;
it is not a second independently editable authority. Do not solve offline use
by synchronizing two writable provider databases. High availability and offline
management are different requirements.

Local, private-VPN, and public reachability are separately requested properties;
where supported, a service may combine them. The UI must explain the actual
boundaries and provider capabilities rather than treating a DNS entry as access
control. Loss of external connectivity must leave local management, configured
local routing, and already archived logs available within their tested limits.

Remote infrastructure should be replaceable from local configuration, approved
provider mappings, and a defined recovery workflow. Replacing or restoring an
edge must not reactivate previously revoked access. The exact controller/edge
installation modes and which upstream components they contain remain proposed;
existing providers may require more than a proxy and tunnel process remotely.
Verify that boundary before promising a minimal edge package.

## Local logs and emergency access

Keep locally archived logs available without reaching the remote provider. A
remote collector should persistently buffer undelivered records and resume with
bounded retention, deduplication, and visible gaps. This requires a verified
collector/provider capability, not just a live log viewer. Do not claim a
compromised remote host's logs are complete or trustworthy; unshipped records may
be altered or lost. The logging stack and what is included by default remain open.

Provide a local administrator/recovery path independent of external SSO. Emergency
isolation should be enforceable at a trusted local boundary rather than relying
solely on the remote server's cooperation. A connector should reach only the
necessary services, not the whole management network. Optional router/firewall
integration needs explicit capability checks, a preview, and user authorization;
this document does not approve any real network changes. Test that isolation
preserves local administration and record revocations that remain unconfirmed.

## Product lifecycle

The supported distribution owns component versions, configuration generation,
persistent volumes, health reporting, upgrades, backup, and recovery instructions.
Ownership means a shared product lifecycle, not forcing component versions to
change only with an Ochotona application release. Automatically install and run
original upstream artifacts through supported APIs/configuration interfaces;
avoid copying/forking their server code merely to distribute them. Compatible
upstream updates should be discovered and qualified automatically, with no routine
manual source change, application release, or per-version manual test required.
The runtime may consume separately authenticated compatibility catalog revisions
and apply an explicitly selected update policy. Coupled component groups still
need a verified supported combination and migration sequence.
Users should not need each bundled component's separate management dashboard for
ordinary Ochotona workflows. Existing externally managed components may become an
advanced option later, but cannot be the prerequisite for the normal local mode.

Backups must account for configuration, mappings to provider resources,
credentials, and relevant local certificate/state data. The exact persistence
and secret-management design is still open. Do not equate backing up policy
files alone with a complete product backup.

New upstream fixes and behavior can benefit users through component-only updates.
Provider-native features can remain accessible through an explicitly supported
native/expert path. A new Ochotona UI or policy meaning requires deliberate
integration, not automatic interpretation of an API schema. Qualifying an update
does not authorize its installation on an externally managed provider. See
[component lifecycle and compatibility](updates.md) for boundaries and tests.

## Scope and acceptance

The first usable milestone is a local vertical slice: install the package, open
the web UI, add a service, preview and confirm its local proxy configuration,
reach it locally, restart the package, and verify that the configuration survives.
Show an explicit DNS/HTTPS setup path and exercise its documented offline limits.
No Pangolin server or VPS may be required for this demonstration.

Later milestones add DNS automation, external provider synchronization, and
additional access-policy features. Every milestone needs observed acceptance
results, including negative cases. A prototype that only writes an allow-list
file is useful research, but does not satisfy the installable-product milestone.

See [synchronization and failure requirements](synchronization.md) for revisions,
deletions, outage behavior, and recovery tests.

## Open implementation choices

- Application stack and repository layout
- Local database and/or declarative configuration format
- Bundled proxy, packaging, versioning, and upgrade strategy
- Local naming, DNS, HTTPS, and identity/recovery setup
- Provider capability mapping and supported upstream versions
- Project license and any specifically reviewed upstream code reuse

The earlier TypeScript/Fastify, React/Vite, SQLite/Drizzle, Traefik, and Compose
plan is a set of candidates, not an accepted stack. Choosing an independent
project does not require reimplementing proxy, VPN, TLS, or identity primitives.
