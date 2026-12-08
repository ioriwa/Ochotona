# Synchronization and failure requirements

Status: Requirements and proposed protocol properties; no working synchronization
engine or native controller/edge protocol is claimed. See [product.md](product.md).

## Authority and observations

The local controller owns intended configuration. Remote providers/edges hold a
projection and report what actually happened. Do not create two writable sources
of truth or depend on a shared remote database for offline local management.
High availability is not a substitute for this separation.

Persist local intent and pending operations across restarts. Track intended,
submitted, acknowledged, and independently observed state separately. The UI
must show the relevant configuration revision and what remains pending or
unconfirmed. A transport receipt alone is not proof of enforcement.

Each resource needs stable identity and a mapping to the provider resources
Ochotona owns. Reconciliation may change or delete those resources only; never
infer ownership of unrelated objects. A provider-side manual edit is drift to
report/reconcile under an explicit policy, not an automatic new local authority.

## Reconciliation, ordering, and deletion

Use versioned desired state and durable delivery bookkeeping. The exact protocol,
revision format, and persistence schema remain design choices. They must support:

- Safe repeated reconciliation without duplicate resources or repeated ambiguous
  side effects; use provider idempotency facilities or explicit observation.
- Detection of stale/out-of-order updates and overlapping writer attempts.
- Correct removal of deleted resources after an outage, through durable deletion
  records and/or a verified complete snapshot of owned desired state.
- Partial failure: local success must not be reported as remote success, and one
  provider failure must not block unrelated local work.
- Explicit validation of an acknowledgement's provider, resource identity, and
  revision before recording it as applied.
- A defined recovery policy for a restored controller, restored edge, lost mapping,
  or reset revision sequence. Do not simply replay an old backup as current intent.

Full desired-state comparison is necessary for drift and deletion handling;
a queue of only create/update events is insufficient. Choose snapshot/delta
mechanisms based on verified provider APIs rather than assuming a native feature.

## Approval, revocation, and reconnection

Connectivity returning does not approve new public exposure. Define which approved
changes remain eligible to apply, and when changed context requires renewed
confirmation. Avoid replaying an old operation that a later change superseded.

A local lockdown/revocation must remain authoritative across reconnection,
restart, backup restoration, and replacement of remote infrastructure. Test stale
snapshots and delayed acknowledgements explicitly. Show when the disconnected
remote endpoint may still hold old configuration; local isolation cannot promise
the disappearance of remote listeners or confirmation from an unreachable host.

The local connector/network boundary should permit emergency isolation without
remote cooperation and without locking out local administration. The concrete
firewall mechanism and its privileges require a separately reviewed design.

## Logs

Local archived records remain readable offline and local collection continues
where its dependencies are available. Remote records cannot arrive during a
partition; buffer them durably at the source where supported and resume delivery
with bounded storage, retention, deduplication, and visible losses. Avoid treating
arrival order as event order. State what survives collector and host restarts.

A compromised source can forge or delete records before transfer. Local archives
reduce reliance on that source but do not prove complete, tamper-proof history.
The logging product, trusted storage, access policy, and default bundle remain open.

## Required failure tests

| Scenario | Expected observation |
| --- | --- |
| Internet unavailable | Local UI, persisted edits, configured local proxy path, local recovery login, and archived logs remain usable within stated dependencies. |
| Add/edit/delete while edge offline | Local changes survive restart; remote status stays pending/unconfirmed. Deleted owned resources are removed when safely reconciled. |
| Reconnect after repeated retries | No duplicate resources, no application of superseded operations, no unsupported protections silently omitted. |
| Out-of-order update/ack | Old revisions cannot overwrite or falsely confirm newer intended state. |
| Partial provider failure | Report per-operation results; unrelated local operations remain available. |
| Local lockdown while edge unreachable | Enforce the verified local boundary; preserve local admin; show remote uncertainty. |
| Reconnect after lockdown | Stale approved operations cannot reopen revoked access. |
| Restore an old backup or replace edge | Detect stale state and require the defined recovery/reconciliation path; do not silently republish old grants. |
| Remote/local collector restart | Retain buffered records within policy; avoid duplication and expose gaps or overflow. |
| External SSO unavailable | Tested local recovery access remains available. |
| First-time remote bootstrap | Connection setup has no circular dependency on the tunnel being configured. |

These are acceptance criteria, not passed tests. Real packet-path, DNS, TLS,
identity, and failure-injection tests are required before claiming offline or
emergency guarantees. No VPS memory/CPU suitability is established by this plan;
measure the actual component footprint and degraded behavior before publishing
minimum requirements.
