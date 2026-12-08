# Access Policy Spike (exploratory)

Status: **Spike / exploratory prototype. Not a product, not an accepted
architecture, not a toolchain commitment.**

Date: 2026-12-07 (updated 2026-12-08)

Product context: Ochotona's intended distribution is one installation and web UI
with a managed local reverse proxy included. It must support standalone local
use without Pangolin or a VPS. This isolated spike is not that package, its
installer, its source-of-truth decision, or its enforcement implementation.
A local database and UI-authored configuration remain valid application choices.
Its Python execution instructions below are for evaluating the experiment only;
users of the eventual product should not have to assemble this tool and a proxy.


## Purpose

Ochotona's core loop is planned as: declarative policy document →
deterministic evaluation → plan (desired vs current) → human-readable diff →
apply (local-only write of generated enforcement config). This spike tests
whether that loop can be expressed small, deterministic, and testable before
the real stack is chosen. It exists to answer concrete design questions, not
to ship features.

## Design questions this spike addresses

1. Can "who can reach what, from where" be decided deterministically with
   explicit deny beats allow at equal priority and default-deny semantics?
2. Is a plan/diff over a rendered enforcement state simple enough to review
   by a human without a database?
3. What does the minimal policy document need to contain (and what would it
   have to grow to become usable)?

## Deliberate constraints

- **No dependencies.** Python 3 standard library only (`unittest` for tests).
  This does not commit Ochotona to Python; it avoids introducing a package
  manager or framework while decisions are open.
- **Local only.** Apply writes a file in the working directory. No network,
  no DNS, no proxy, no service interaction of any kind.
- **Default-deny.** Anything not explicitly allowed is denied; the spike
  verifies this is the fallback, not an afterthought.
- **Determinism.** Same policy input always yields byte-identical rendered
  output and identical diff ordering.

## Semantics (proposal, subject to Phil's decision)

- Rules have an `effect` (`allow` or `deny`), optional `principal` (name or
  group), `service`, `actions`, `source` (CIDR or `*`), and an integer
  `priority` (default 0, higher wins).
- Matching rule: principal matches by name or group membership, source must
  be contained in the rule CIDR (or rule says `*`), action must be listed
  (or empty list = any action).
- Resolution: among all matching rules, highest priority wins; at equal
  priority, any matching `deny` beats `allow`; remaining ties break
  deterministically by rule id. No match → **deny**.
- The rendered enforcement state is the sorted set of effective allow
  entries `(principal, service, action, source-network)`. The plan diffs the
  previously applied state against the newly rendered state.

## Layout

```
policy_spike/
  model.py      # policy document parsing + validation
  evaluate.py   # deterministic decision function
  plan.py       # rendered state + diff
  apply.py      # local-only atomic write
  __main__.py   # CLI: evaluate | plan | apply
example-policy.json
tests/          # unittest suite (stdlib)
```

## Running (on a host with Python 3.11+)

```sh
python3 -m unittest discover -s tests -v
python3 -m policy_spike plan --policy example-policy.json
python3 -m policy_spike apply --policy example-policy.json --out /tmp/ochotona-spike-enforcement.json
python3 -m policy_spike plan --policy example-policy.json --state /tmp/ochotona-spike-enforcement.json
```

## Open semantic questions (spike learnings)

These emerged while building the prototype. They are open questions for a
future architecture decision record, not decisions, and not final semantics.

1. **Hardcoded render action matrix.** `plan.py` renders over a fixed
   `RENDER_ACTIONS = ("read", "admin")` while the policy model accepts
   arbitrary action strings. The rendered state therefore depends on a
   constant that the policy document does not control. A real system needs an
   explicit action vocabulary (declared in the policy or in service
   definitions) instead of a code-level list.
2. **Source approximation.** Rendering evaluates each entry with the
   principal's own network as the source address
   (`decide(..., source=str(network.network_address))`). At request time the
   real source is the client address, which is not known when the state is
   rendered. The rendered state is a projection over principal networks, not
   the enforcement truth; network-scoped rules and "source unknown" requests
   interact in ways this spike only models loosely (see 3).
3. **Unknown-source asymmetry.** A rule with source `*` matches even when the
   source is unknown, while a network-scoped rule cannot match an unknown
   source (`evaluate._source_matches`). Whether that asymmetry is the right
   default — and how runtime "unknown source" should be represented in a
   rendered state — is unresolved.
4. **Rule id as semantic tie-breaker.** Remaining ties break by lexicographic
   rule id. If ids are generated rather than authored, that tie-break is
   effectively arbitrary. A decision record should require authored ids, or
   treat same-priority ambiguous overlaps as a validation error instead of a
   silent tie-break.
5. **State file is an unvalidated contract.** `load_state_json` trusts the
   on-disk schema; a hand-edited or corrupted state file can crash the diff or
   mismatch silently. Versioning and schema validation of the state artifact
   are not addressed.
6. **No time, context, or lifecycle conditions.** The model has no expiry,
   schedules, or request context (device posture, MFA). This spike proves the
   minimal core only; the real semantics will need to decide how those attach
   without breaking determinism of plan output.
7. **Static identity snapshot.** Group membership is a flat list on each
   principal. Real identity sources change over time; policy evaluation
   implicitly assumes a snapshot. When and how that snapshot is taken is an
   open operational question.

## What this spike does NOT do

- No enforcement integration (no Traefik, no WireGuard, nothing real).
- No storage, no sync, no UI, no identity provider integration.
- No claim that these semantics are final; they are the thing under test.
