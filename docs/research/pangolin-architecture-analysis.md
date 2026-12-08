# Pangolin Architecture Analysis (reference, read-only)

Status: Research note, not an accepted design
Date: 2026-12-07
Reference: `github.com/fosrl/pangolin` at revision
`4b314f65690300f88709ef65507fce911046b5d9` (2026-12-07), inspected via a
local read-only reference clone.

All claims below link to exact upstream files at that revision. This document
describes Pangolin as a reference for Ochotona. No upstream code, assets, or
configuration is copied into this repository. See
[Licensing notes](licensing-notes.md) for the licensing evidence that constrains
reuse.

## 1. What Pangolin is

Pangolin is an identity-aware reverse proxy and WireGuard-based VPN platform
with a web dashboard (`README.md`). It is built as one repository containing:

- `server/` — Express API server (TypeScript, esbuild-bundled), the control plane.
- `src/` — Next.js dashboard (App Router).
- External enforcement/data-plane components that talk to the server:
  - **Traefik** — the actual HTTP/TCP reverse proxy enforcing public resources
    (`server/routers/traefik/`, `server/lib/traefik/getTraefikConfig.ts`).
  - **Badger** — Traefik plugin performing session verification
    (`server/routers/badger/`).
  - **Newt** — user-space site connector (WireGuard) registering private
    networks (`server/routers/newt/`).
  - **Olm** — desktop/client connector for private resources
    (`server/routers/olm/`).
  - **Gerbil** — exit-node coordination (`server/routers/gerbil/`).

Storage is SQLite or Postgres with mirrored schemas
(`server/db/pg/schema/schema.ts`, `server/db/sqlite/schema/schema.ts`;
parity is a documented hard rule in `AGENTS.md`). Redis appears in
integration-test and queue-related paths (`docs/testing.md`,
`AGENTS.md`). Configuration is YAML plus environment variables, validated with
zod (`server/lib/readConfigFile.ts`, `server/lib/getEnvOrYaml.ts`,
`config/config.example.yml`).

## 2. Core domain model

### 2.1 Two resource kinds

`docs/resources.md` documents the central split:

| | Public resource (`resource`) | Private resource (`siteResource`) |
| --- | --- | --- |
| Exposure | Traefik on a domain/port, protected by Pangolin auth | Only via Pangolin clients over the tunnel |
| Table | `resources` | `siteResources` |
| Modes | `http`, `tcp`, `udp`, `ssh`, `rdp`, `vnc`, `inference` | `host`, `cidr`, `http`, `ssh`, `inference`, `gateway` |
| Backends | separate `targets` table (`server/routers/target/`) | fields on the resource + `siteNetworks` |
| Access joins | `roleResources`, `userResources`, whitelist, policies | `roleSiteResources`, `userSiteResources`, `clientSiteResources` |

Upstream treats "every resource" as both kinds; most capabilities must be
implemented twice (`docs/resources.md`, naming rules in `AGENTS.md`).

The `resources` table (`server/db/sqlite/schema/schema.ts`, ~line 159) mixes
identity, routing, proxy behavior, and UI concerns in one row: domain/SSL,
block access, proxy ports, sticky sessions, load-balancing strategy, request/
response headers, proxy protocol, maintenance mode, mTLS flags. This is
evidence of scope growth in a single entity — relevant when designing Ochotona's
service model.

### 2.2 Access control

- Per-resource access: role and user joins checked in
  `server/lib/canUserAccessResource.ts` (role join OR user join; no deny
  rules at this layer).
- Resource policies (`server/routers/policy/`): SSO, password, pincode,
  basic-auth, email whitelist, mTLS, and ordered rules.
- Policy rules (`RuleSchema` in `server/lib/blueprints/types.ts`, ~line 158):
  `action: allow | deny | pass`, `match: cidr | path | ip | country |
  country_is_not | asn | region | method`, a value, optional priority and
  enabled flag. Country/ASN matching depends on optional MaxMind databases.
- Identity: built-in users/roles (`server/routers/user/`, `role/`) plus IdP/
  SSO integration (`server/routers/idp/`, `orgIdp/`).
- Access decisions are logged for audit (`server/lib/logAccessAudit.ts`,
  `server/routers/auditLogs/`).

### 2.3 Declarative configuration ("blueprints")

Pangolin has a declarative YAML config concept:

- Schema: `ConfigSchema` in `server/lib/blueprints/types.ts` with keys
  `public-resources`, `private-resources`, `public-policies`, `sites`
  (kebab-case keys; DB fields are camelCase).
- Apply: `server/lib/blueprints/applyBlueprint.ts` writes the config
  **directly into the database** and then pushes messages to sites/clients.
  There is **no plan or diff stage**: applying a blueprint mutates state
  immediately (validated by zod before apply).
- Export: `server/lib/blueprints/exportResourceBlueprint.ts` and
  `server/lib/blueprints/applyBlueprint.ts` emit YAML.
- Newt also accepts Docker labels parsed into the same schemas
  (`server/lib/blueprints/parseDockerContainers.ts`,
  `docs/resources.md` checklist item 6).

The blueprint concept is a good fit for Ochotona's "define services once,
synchronize when connectivity allows" goal, but Pangolin's apply path is
state-mutation-first rather than plan-first.

### 2.4 Enforcement generation

`server/lib/traefik/getTraefikConfig.ts` (~926 lines) reads resources, targets,
domains, sites, redirects, and exit nodes from the DB and generates Traefik
dynamic configuration on demand, served through
`server/routers/traefik/`. Auth for public resources is delegated to Badger at
request time. The control plane never proxies traffic itself — a clean
separation worth keeping.

### 2.5 Runtime assumptions

- **Cloud is optional but ambient.** Pangolin Cloud is the promoted default
  (interpretation of the `README.md` deployment options, not a quoted claim),
  anonymous telemetry is on by default
  (`server/lib/readConfigFile.ts`, `app.telemetry.anonymous_usage` default
  `true`), and billing/Stripe logic lives in enterprise code
  (`server/lib/billing/tierMatrix.ts`, `server/private/lib/`).
- **Offline handling is detection, not operation.**
  `server/lib/offlineThresholds.ts` only marks connectors offline after missed
  pings; the server itself assumes it is reachable for auth and config.
- **Enterprise split.** `server/private/` is commercial-only; OSS builds get
  stubs via the `#dynamic` alias mechanism (`docs/enterprise-private-code.md`,
  `esbuild.mjs`). Enterprise adds DNS serving, approvals, advanced policies,
  billing, and more (`server/private/routers/`, `src/app/[orgId]/settings/(private)/`).
- **Build/test requirements.** npm + Node/TypeScript, esbuild bundling,
  drizzle migrations generated per release, `node:test` test framework
  requiring a dev database (`AGENTS.md`, `docs/testing.md`,
  `docs/database.md`).

## 3. Overlap and gap analysis for Ochotona

Ochotona's stated goals (`README.md`): centralized service and access
management; local-only/VPN-only/public access policies; offline-capable
configuration; automatic synchronization; local reverse proxy and DNS;
provider-independent integrations including Pangolin and NetBird; local
logging; emergency lockdown.

### 3.1 Useful reference material (patterns, not code)

1. **Two-plane separation**: control plane (policy, state) vs enforcement
   (Traefik/Badger, WireGuard connectors). Ochotona should stay out of the
   data path in the MVP.
2. **Policy rule schema shape**: matcher types + action + priority is a
   proven, compact model (`RuleSchema`). Ochotona can adopt the shape in its
   own schema with fewer matchers initially (`cidr`, `path`, `method`,
   explicit allow/deny) without copying code.
3. **Blueprint-style declarative config**: a single document describing
   services and policies is exactly Ochotona's "define once, sync later"
   story.
4. **Resource modes** (http/tcp/ssh...) as an enum to grow into, not to build
   all at once.
5. **Offline detection thresholds** as a concept for status, adapted to
   Ochotona's offline-first stance.
6. **Audit logging of access decisions** as a first-class concern.

### 3.2 Components to integrate rather than reimplement

- The local proxy engine (Traefik or similar) should be included and managed
  in Ochotona's normal installation. Reusing an established engine does not
  require users to install a separate proxy product or configure another UI.
- WireGuard/VPN data planes and client apps (Pangolin Newt/Olm, NetBird, or
  Tailscale) — integrate as providers.
- SSO/IdP, DNS providers, certificate authorities — use established components
  and explicit integrations. Their setup and offline dependencies must be
  explained in Ochotona's unified configuration flow.

### 3.3 What Ochotona must do differently

1. **Local-first source of truth.** Ochotona owns a local, provider-independent
   model edited through its web UI. A local database is compatible with this
   requirement; file authoring/import/export is an option, not a prerequisite.
   Pangolin or another remote provider must not become the authority required
   for ordinary local operation. Storage selection remains open.
2. **Plan before apply.** Pangolin blueprints mutate the DB directly with no
   diff or dry-run. Ochotona should generate a deterministic plan (desired vs
   current), show the diff, and apply only on explicit confirmation — the
   dry-run/apply boundary is a core product property, not a feature.
3. **No ambient telemetry/cloud dependency.** Defaults must be local-only;
   phone-home must be opt-in and absent, not merely disableable.
4. **No open-core/private-code split at this stage.** Pangolin's `#dynamic`
   stub machinery is a maintenance burden that only pays off with a commercial
   tier. Ochotona starts single-edition; the license decision is deferred to
   Phil independently.
5. **Smaller entity model.** Pangolin's `resources` row shows how proxy flags,
   identity, and UI state accumulate. Ochotona should separate service
   definition, access policy, and enforcement state.
6. **Offline is the normal case, not the degraded case.** Sync to providers is
   an opportunistic projection of local state, with pending-change tracking,
   never a prerequisite for local operation.

### 3.4 Product direction clarified after the research (2026-12-08)

Phil requires an integrated product: one installation and web UI, with a managed
local reverse proxy included. Standalone local use must work without Pangolin,
NetBird, a VPS, or a cloud account. Multiple internal containers are acceptable;
manual assembly of separately managed products is not the normal installation.

The first usable milestone is a local vertical slice: install Ochotona, register
a service in the UI, persist it locally, preview and confirm local routing, and
reach it through the included proxy. DNS/HTTPS prerequisites and offline limits
must be explicit. Pangolin is the first intended optional remote-access provider;
its server, account, and network requirements still need a clear setup flow.

The isolated policy spike is research evidence, not this application milestone.
The earlier file-only/control-plane-only MVP outline is superseded by this
product direction. Detailed stack, packaging, storage, and component choices
remain proposals requiring validation.

## 4. Licensing constraints (summary)

Full evidence in [licensing-notes.md](licensing-notes.md). Key points:

- Upstream `LICENSE`: default AGPL-3, with dual Fossorial Commercial License
  for paying customers; per-file headers govern.
- 281 files under `server/private/` carry the commercial header (count at the
  pinned revision); they are not usable even under AGPL terms without a
  commercial agreement.
- This research task copied no upstream source. Future reuse of specific
  components requires a review of their exact licenses, dependencies, and
  provenance; an independent product does not require reimplementing every
  component. A full fork and Ochotona's own license remain separate decisions.
