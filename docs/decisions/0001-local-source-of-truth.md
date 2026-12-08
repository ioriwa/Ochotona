# 0001: Local file-based source of truth for access policy

Status: Proposed

Author: Takumi (automated draft for Phil's review)
Date: 2026-12-08
Related: PR #2 (Pangolin architecture analysis), PR #3 (access policy spike),
[template](template.md)

## Context

Ochotona is planned as a local-first access control plane for homelabs: who can
reach which service, from where, under which conditions. Two evidence sources
inform this proposal:

1. **Reference analysis (PR #2).** Pangolin, the closest existing open-source
   reference, stores its state in a database (SQLite/Postgres with mirrored
   schemas) and its declarative "blueprint" apply path mutates the database
   directly, with no plan or diff stage
   (`docs/research/pangolin-architecture-analysis.md`, sections 1 and 2.3).
   Its `resources` table mixes identity, routing, proxy behavior and UI
   concerns in one row — evidence of scope growth in a database-centric model.
   Pangolin also depends on server-side components (server, dashboard) that
   must run for the control plane to work.

2. **Spike evidence (PR #3).** An exploratory, dependency-free prototype
   (`spikes/access-policy/`) demonstrated that the core loop — declarative
   policy document → deterministic evaluation → plan → human-readable diff →
   local-only apply — can be expressed in a small, fully testable form
   (29 passing unit tests, Python standard library only). The spike also
   surfaced seven open semantic questions (see its README, "Open semantic
   questions"), which this record deliberately does not resolve.

Constraints from the project charter: local-first operation without mandatory
cloud connectivity, explicit consent before publishing services, security and
privacy by design, clean modular architecture, and usability without a running
database or dashboard for the core decision loop.

Unresolved assumptions this record does **not** decide: the implementation
language and toolchain, the enforcement backends, identity source integration,
policy distribution/synchronization, and the full semantic model (actions,
time/context conditions, unknown-source behavior, identity snapshots).

## Decision

Proposed: the source of truth for Ochotona's access policy is a **human-readable,
declarative policy document stored in local files** (under version control or
backup like any other config), not a database and not a remote service.

Proposed scope of this decision:

- Policy is authored and reviewed as data (a document), not created
  imperatively through an API or UI that writes to a hidden store.
- Changes follow the deterministic loop: evaluate policy → render desired
  enforcement state → diff against the last applied state → apply locally.
  Nothing takes effect without passing a reviewable diff.
- The core decision loop works with no database, no network service, and no
  cloud dependency; optional integrations may attach to it later.
- Default-deny semantics: anything not explicitly allowed is denied.

Explicitly out of scope for this record: enforcement integration details,
identity provider choice, UI, multi-node synchronization, and license choices.
These remain separate future decisions.

This record stays **Proposed** until Phil accepts it. No implementation
follows from it before that.

## Alternatives

1. **Database-backed control plane (Pangolin model).** Pros: mature reference,
   concurrent access, queryable history, natural fit for a multi-user API and
   dashboard. Cons: mandatory server + database for the core loop, schema
   migration burden, state harder to review by humans (diffs live in app code),
   heavier operational footprint — in tension with local-first and
   "understandable without infrastructure" goals.
2. **Remote/cloud-managed policy.** Pros: central management, easy multi-site.
   Cons: contradicts the core local-first requirement; a cloud outage would
   take the control plane with it. Rejected by project charter, listed for
   completeness.
3. **Plain config files without a plan/diff loop (e.g., hand-edited proxy
   configs).** Pros: zero machinery. Cons: no deterministic evaluation, no
   default-deny guarantee as a property of the system, no reviewable diff
   between desired and actual state — errors are discovered at request time or
   never.
4. **Database-backed state with file-authored policy as the source (hybrid).**
   Files remain the reviewable truth; a database caches derived state for
   scale. Pros: keeps reviewability, adds scale headroom. Cons: two state
   representations to keep consistent; complexity that is premature until a
   concrete scale requirement exists. Kept as a later evolution option, not
   the initial proposal.

## Consequences

- **Offline behavior:** the policy document, evaluation, plan and apply work
  with no network. Remote access enforcement may still need connectivity at
  the enforcement layer; that is separate from the source of truth.
- **Security:** default-deny plus a mandatory reviewable diff reduces the blast
  radius of policy mistakes. Files must be protected with normal filesystem
  hygiene; the policy document may reveal service topology, so it is private by
  default.
- **Maintenance:** no schema migrations for the core loop; history comes from
  whatever stores the files (git). Determinism of rendered output must be
  maintained as an invariant and tested.
- **Compatibility/scale:** file-based truth assumes a single-writer or
  merge-resolved workflow. Large numbers of principals/services or concurrent
  editors may eventually require the hybrid option; that is a future decision
  with concrete evidence, not a reason to add a database now.
- **Remaining risks:** the seven open semantic questions from the spike
  (hardcoded action vocabulary, source approximation, unknown-source
  asymmetry, rule-id tie-breaking, unvalidated state artifact, missing
  time/context conditions, static identity snapshots) must be resolved in
  follow-up records before the semantics are treated as final.

## Validation

Acceptance criteria for this proposal, if accepted:

1. A follow-up implementation plan is written against these constraints before
   any toolchain choice.
2. The deterministic loop (evaluate → plan → diff → apply) remains covered by
   tests with stable, byte-identical rendered output for identical input.
3. Default-deny is verified by an explicit test, not assumed.
4. The open semantic questions list is carried forward and each is resolved or
   consciously deferred in a later record.

Evidence so far: `spikes/access-policy/` (PR #3) validates feasibility of the
loop in miniature; 29 unit tests pass on Python 3.13.5 (observed 2026-12-08).
This is spike evidence only — no production behavior is claimed.
