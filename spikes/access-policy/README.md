# Access Policy Spike (exploratory)

Status: **Spike / exploratory prototype. Not a product, not an accepted
architecture, not a toolchain commitment.**

Date: 2026-12-13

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
python3 -m policy_spike plan --policy example-policy.json --state /tmp/state.json
python3 -m policy_spike apply --policy example-policy.json --state /tmp/state.json --out /tmp/enforcement.json
```

## What this spike does NOT do

- No enforcement integration (no Traefik, no WireGuard, nothing real).
- No storage, no sync, no UI, no identity provider integration.
- No claim that these semantics are final; they are the thing under test.
