# 0003: Application stack for the local vertical slice

Status: Accepted for this scoped implementation task (Phil, 2026-12-14: use
the previously discussed stack candidates as the starting point and settle
routine reversible details within the task). Reversible; can be revisited
before any release.

## Context

The product requires one installation with one web UI, a managed original
upstream proxy, local persistence, and independent component updates. The
earlier plan named candidates — TypeScript/Fastify, React/Vite,
SQLite/Drizzle, bundled Traefik, Compose packaging — without accepting them.
Implementation cannot start without a concrete baseline, but the plan forbids
planning-only deliverables.

## Decision

Adopt the candidate stack for the first vertical slice:

- **Backend:** TypeScript on Node.js (>= 20) with Fastify 5.
- **Frontend:** React 19 with Vite, served as static files by the backend.
  No component library; small hand-written CSS. The UI surface is small and a
  dependency here would be maintenance cost without payoff at this stage.
- **Persistence:** SQLite via better-sqlite3 with hand-written SQL migrations
  in `apps/server/src/db.ts`. **Drizzle is deferred**: at the current schema
  size (five tables) an ORM adds a build-time codegen step and a dependency
  without measurable benefit. The choice is reversible — the schema is plain
  SQL, and `VACUUM INTO` snapshots keep backup/restore independent of any ORM.
  Revisit if the schema grows relationships, or if type-safe query building
  starts paying off.
- **Managed proxy:** the original official Traefik artifact (binary in
  process mode, container image in Compose mode), fetched and SHA-256
  verified. No vendored or forked proxy source.
- **Packaging:** Docker Compose bundle in `deploy/` for container installs;
  a documented process mode for single-host runs. One product, one workflow.

## Alternatives

- **Drizzle/Kysely now:** better type safety, more moving parts. Deferred,
  not rejected.
- **Next.js or SSR for the UI:** unnecessary for an authenticated local
  admin UI; a static SPA served by the backend keeps one process boundary.
- **PostgreSQL:** stronger concurrency story, heavier installation. SQLite is
  the local-first default; reconsider only if concurrent writers appear.
- **Caddy instead of Traefik:** smaller footprint, but Traefik was the
  discussed candidate and its file-provider API fits the projection model.
  Not reconsidered here without evidence.
- **Declarative file as the only source of truth:** conflicts with the web UI
  and database requirements in docs/product.md; SQLite remains primary, file
  export can be added later.

## Consequences

- One `npm run build` produces backend and UI; one process serves both.
- Component (Traefik) versions are pinned independently in catalog metadata;
  an application release is not required for compatible component updates.
- Offline: installed artifacts run without connectivity; the first download
  and certificate issuance need connectivity (documented in the runbook).
- Security surface: local admin password (scrypt), httpOnly session cookies,
  single-use server-side confirmation tokens, local-only proxy binding,
  explicit refusal of unenforceable reachability.

## Validation

- 38 server unit/integration tests (renderer, validation, plan/apply/token
  semantics, backup/restore, API auth and negative cases).
- Real Traefik 3.8.2 binary loads the generated configuration without errors
  (verified in the development sandbox; see docs/local-slice.md for the
  traffic-path verification gap imposed by sandbox network isolation).