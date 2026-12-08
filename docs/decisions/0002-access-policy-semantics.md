# 0002: Access policy semantics — open questions and proposed directions

Status: Proposed

Author: Takumi (automated draft for Phil's review)
Date: 2026-12-08
Related: ADR-0001 (local, provider-independent source of truth), PR #3 (access policy
spike, `spikes/access-policy/`), [template](template.md)

## Context

ADR-0001 proposes locally owned state and a reviewable change loop; it defers the full
semantic model to a follow-up record — this is that record. The spike
(PR #3) proved the loop works in miniature (evaluate → plan → diff → apply,
default-deny, byte-identical rendering) and surfaced seven open semantic
questions in its README ("Open semantic questions").

This record does not decide any of them. It structures each question with
concrete options and a tentative recommendation, so Phil can accept, reject,
or redirect them individually. Nothing here commits to an implementation,
a stack, or a schema.

## Product context

Ochotona is intended as one installable product with one UI and a managed local
reverse proxy included. Local use must work without Pangolin, NetBird, or a VPS.
These policy questions concern part of that product, not a requirement for users
to assemble a policy CLI and separately install a proxy. They do not select a
storage format or replace the first integrated local service-management milestone.

## The seven questions

### Q1 — Action vocabulary

The spike renders enforcement entries over a hardcoded action list
(`read`, `admin`) while the policy model accepts arbitrary action strings,
so rendered state depends on a code constant the policy document does not
control.

Options:

- **A. Declared action vocabulary in the policy document.** A top-level
  `actions` block (or per-service action definitions) that both rules and
  rendering must reference; unknown actions are a validation error.
  Pros: policy is self-describing; render matrix is data, not code.
  Cons: policies must be kept in sync with services they name.
- **B. Fixed vocabulary in the toolchain.** Hardcode a small set in the
  application, reject unknown actions at validation. Pros: simple, no
  policy duplication. Cons: vocabulary changes require code changes;
  services cannot extend it.

**Tentative recommendation: A.** It keeps the policy document as the single
self-describing policy model. Its storage in a local database, files, or a
deliberate combination remains open under ADR-0001.

### Q2 — Source approximation in rendered state

The spike renders each entry using the principal's own network as source,
but at request time the source is the client address, unknown at render time.
The rendered state is a projection, not the enforcement truth.

Options:

- **A. Render per principal-network projection, clearly labeled as such.**
  Keep current behavior, but make the projection semantics explicit in the
  state artifact and diff output (e.g., a `projection: principal-networks`
  marker).
- **B. Render only principal/service/action, defer source resolution to
  runtime.** The rendered state is source-agnostic; network-scoped rules
  are evaluated per request. Pros: honest separation of plan-time and
  request-time. Cons: diff shows less; some drift invisible at plan time.

**Tentative recommendation: A for now, revisit with B when real enforcement
backends are chosen.** The plan-time diff is only reviewable if it shows as
much as is knowable at plan time; whether that includes source networks
depends on how enforcement actually consumes the state.

### Q3 — Unknown-source asymmetry

A rule with source `*` matches requests of unknown source; a network-scoped
rule cannot. This asymmetry is unreviewed.

Options:

- **A. Keep asymmetry, make it a tested invariant.** `*` means "any source
  including unknown"; scoped rules never match unknown source.
- **B. Require explicit `unknown` source token.** A separate source class
  that rules must opt into; `*` stays "any known source".
- **C. Deny unknown source unconditionally** unless a rule explicitly allows
  it via `*`.

**Tentative recommendation: C, implemented as a consequence of A's wording.**
Default-deny is the project's core property; unknown source should fall to
deny unless a rule explicitly covers it, and that behavior must be pinned by
an explicit test (ADR-0001 validation criterion 3).

### Q4 — Rule id tie-breaking

The spike sorts by priority, then deny before allow, then lexicographic rule id.
IDs therefore select the reported matching rule among equal-priority rules of
the same effect; they do not choose allow versus deny. Stable audit identity
and changing conflict resolution are separate questions.

Options:

- **A. Require authored, unique, stable rule ids.** Validation rejects
  duplicates; authorship/provenance of an arbitrary string cannot be inferred
  from its syntax alone.
- **B. Treat same-priority ambiguous overlaps as validation errors.** If two
  matching rules at equal priority disagree in effect and neither is more
  specific, refuse to evaluate. This would deliberately change the current
  deny-wins behavior and requires a separate explicit decision; the spike has
  no specificity ordering.
- **C. Keep id tie-break as-is.**

**Tentative recommendation: stable unique IDs for auditability; discuss B
separately.** Do not portray the existing ID tie-break as silently granting
access over a matching same-priority deny. Any replacement of deny-wins needs
explicit semantics and tests.

### Q5 — State file is an unvalidated contract

`load_state_json` trusts the on-disk schema; a corrupted or hand-edited
applied-state file can crash or silently mismatch the diff.

Options:

- **A. Version the state artifact and validate on load.** A `schema_version`
  field plus explicit validation with a clear error on mismatch; unknown or
  newer versions are refused, not guessed.
- **B. Regenerate state instead of trusting it.** Treat the last applied
  state as a cache; always re-derive from policy. Loses the "what did we
  actually apply" audit trail.

**Tentative recommendation: A.** The applied-state artifact is the audit
record of what was last applied; it must be validated, versioned, and
refuse-to-guess on corruption. B defeats the purpose of a diff against
applied state.

### Q6 — Time, context, and lifecycle conditions

The model has no expiry, schedules, or request context (device posture,
MFA). Adding them later must not break determinism of plan output.

Options:

- **A. Defer entirely.** Minimal core first; conditions are a later ADR
  with real requirements behind them.
- **B. Design the extension point now, unimplemented.** E.g., policy rules
  may carry a `conditions` block that the evaluator rejects as
  "not yet supported", reserving the schema shape.

**Tentative recommendation: A, with a naming caution.** Speculative
condition schemas are a maintenance cost with no consumer yet. The only
pre-commitment worth making: rule parsing should be forward-compatible
(unknown fields in a rule are rejected with a clear error rather than
silently ignored), so future condition fields can be added deliberately.

### Q7 — Static identity snapshot

Group membership is a flat list per principal; real identity sources change
over time. When is the snapshot taken, and what does evaluation guarantee?

Options:

- **A. Policy document owns identity (flat lists, authored).** Deterministic
  and reviewable; drifts from real identity sources, requiring explicit
  refresh.
- **B. External identity source, snapshot at plan time.** Evaluation uses
  the snapshot recorded in the state artifact; plan output shows which
  snapshot it used.

**Tentative recommendation: A initially, B as the documented evolution.**
Homelab scale and local-first goals favor authored identity; if that stops
being true, B keeps determinism by making the snapshot part of the plan
output. This is also the least reversible-looking choice, so it is flagged:
deciding A early does not preclude B, but a UI or API that writes identity
ad-hoc would.

## Decision

None of the above is decided. This record exists to give Phil seven
individually decidable questions instead of one large semantic negotiation.
Each becomes Accepted only with Phil's explicit acceptance.

## Alternatives

The alternative to structuring the questions now was to leave them as prose
in the spike README. Rejected: prose without options invites accidental
decisions during implementation; explicit options make each choice visible
and reviewable, per the project's plan/diff philosophy applied to design
itself.

## Consequences

- If accepted as a framing document, future ADRs resolve subsets of these
  questions (e.g., 0003 could cover Q4/Q5, the validation-hardening pair).
- The spike stays valid as evidence regardless of which options are chosen;
  no spike rework is implied.
- Remaining risk: recommendations are Takumi's tentative views, not
  consensus; Phil may prefer different options with valid reasons.

## Validation

Acceptance criteria for this record, if accepted:

1. Each question is answered (accepted option, rejected, or deferred with a
   reason) before a follow-up implementation plan is written.
2. Any option chosen here that contradicts ADR-0001 is resolved in favor of
   explicit documentation of the conflict.

Evidence: `spikes/access-policy/` (PR #3) README, "Open semantic questions"
sections 1–7, which this record structures one-to-one.
