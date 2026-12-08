# 0001: Local, provider-independent source of truth

Status: Proposed

Author: Takumi (initial draft), revised by Codex for Phil's clarified product scope
Date: 2026-12-08
Related: PR #2 (research), PR #3 (policy spike), [template](template.md)

## Context

Phil requires one installable Ochotona product with one web interface and a
managed local reverse proxy included. Local service administration and traffic
must work without Pangolin, NetBird, a VPS, or a cloud account. Optional external
providers extend local operation rather than determine whether it works.

This revision replaces the initial file-only proposal. Local-first describes
ownership and availability of state, not a prohibition on databases. The UI
should support ordinary configuration without hand-editing files. Internally
separating the controller and proxy does not require separate user installations.

The earlier implementation plan proposed TypeScript/Fastify, React/Vite,
SQLite/Drizzle, Traefik, and Compose. Those remain candidates rather than accepted
choices. The dependency-free Python spike demonstrates a small policy loop;
it provides no evidence that a database is unsuitable or that a file alone is
a complete product state/backup format.

## Decision

Proposed: Ochotona owns the locally persisted, provider-independent desired
configuration. Its UI/backend manage services and their intended access; optional
provider adapters project that model into local managed components and external
systems. A remote provider must not be required for ordinary local administration.

Access-changing operations follow validation, plan, explicit confirmation,
application, and observed-result reporting. Desired, rendered, and actually
enforced states are distinct. Pending external changes remain visible and must
not be reported as synchronized until verified.

The product distribution includes a managed local proxy behind a shared setup,
update, backup, and recovery workflow. This is compatible with multiple internal
processes or containers. No installer or packaging implementation exists yet.

The persistence representation remains undecided. Evaluate a local database,
file-authored policy, or a deliberate combination against UI editing, migration,
concurrency, audit, credentials, backup/restore, and provider mappings. File
import/export may complement database storage without becoming the primary UI.

This record stays Proposed until Phil accepts the technical decision. The
integrated product experience is an already clarified requirement; it does not
by itself accept a stack, storage format, or deployment implementation.

## Alternatives

1. **Local database managed through the UI/backend.** Natural fit for resources,
   operation history, concurrent edits, and provider mappings. Requires schema
   migrations and a clear backup/restore path. Compatible with offline use.
2. **Local declarative files as authority.** Reviewable and potentially useful
   for automation/git workflows. Requires format migrations, validation, safe
   writes, concurrency handling, and a defined relationship to UI edits.
3. **Deliberate hybrid.** For example, a local database with explicit export/import
   or generated component configuration. Ownership and reconciliation must be
   specified; avoid two competing authorities.
4. **Remote-provider-owned primary state.** Conflicts with standalone local
   operation if ordinary work depends on reaching that provider.

## Consequences

- Local-only use includes the proxy; a separately installed Pangolin server is
  not a prerequisite. DNS, certificate, and identity dependencies need separate
  validation before claiming full offline behavior.
- The backend, persistence, and managed proxy need a coordinated lifecycle and
  a complete backup/recovery story. Policy-file backup alone is insufficient.
- Integrations report capabilities and refuse unsupported protection requirements.
  A local DNS name alone is not proof of local-only reachability.
- The initial spike's action matrix, CIDR projection, state validation, and other
  semantic limits must be resolved before actual enforcement relies on them.
- Further ADRs should address storage, packaging, identity/recovery, and provider
  contracts. This record selects none of their concrete technologies.

## Validation

1. Install one supported package in a clean environment and open its web UI.
2. Add a service, preview and confirm its local configuration, and reach it
   through the included proxy using a documented DNS/HTTPS setup path.
3. Restart the package and verify configuration is retained.
4. Disconnect the internet and verify the specified local workflows still work;
   record DNS, TLS, and identity limitations explicitly.
5. Perform these checks without a Pangolin/NetBird server or VPS.
6. In later integration tests, isolate provider failures from local workflows,
   verify recovery, and never present pending operations as applied.

These are future acceptance checks. The research and 29-test Python spike do not
constitute their completion. No deployment, license, code-reuse, or merge decision
is made by this record.
