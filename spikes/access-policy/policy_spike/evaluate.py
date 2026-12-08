"""Deterministic access decisions.

Semantics (proposal under test, see README.md):

- Default deny: no matching rule -> deny.
- A rule matches when principal name or group matches, the service matches
  (or is omitted), the requested action is listed (or the list is empty),
  and the source address belongs to the rule network (or source is '*').
- Among matching rules, higher priority wins.
- At equal priority, any matching deny beats any matching allow.
- Remaining ties break by rule id (lexicographic) so results never depend on
  document order.
"""

from __future__ import annotations

import ipaddress
from dataclasses import dataclass

from .model import Policy, Principal


@dataclass(frozen=True)
class Decision:
    allowed: bool
    # Rule that decided, or None for the default-deny fallback.
    matched_rule: str | None
    reason: str


def _principal_matches(rule_principal: str | None, principal: Principal) -> bool:
    if rule_principal is None:
        return True
    return principal.name == rule_principal or rule_principal in principal.groups


def _source_matches(rule_source, source: str | None) -> bool:
    if rule_source is None:  # rule source is '*'
        return True
    if source is None:
        # No source known: a network-scoped rule cannot be verified.
        return False
    try:
        addr = ipaddress.ip_address(source)
    except ValueError:
        return False
    return addr in rule_source


def _rule_matches(rule, principal: Principal, service: str, action: str, source: str | None) -> bool:
    if not _principal_matches(rule.principal, principal):
        return False
    if rule.service is not None and rule.service != service:
        return False
    if rule.actions and action not in rule.actions:
        return False
    return _source_matches(rule.source, source)


def decide(
    policy: Policy,
    principal: Principal,
    service: str,
    action: str,
    source: str | None = None,
) -> Decision:
    matching = [r for r in policy.rules if _rule_matches(r, principal, service, action, source)]
    if not matching:
        return Decision(allowed=False, matched_rule=None, reason="default-deny: no matching rule")

    # Order: priority desc, deny before allow at equal priority, id asc.
    matching.sort(key=lambda r: (-r.priority, 0 if r.effect == "deny" else 1, r.id))
    winner = matching[0]
    reason = f"rule {winner.id} ({winner.effect}, priority {winner.priority})"
    return Decision(allowed=winner.effect == "allow", matched_rule=winner.id, reason=reason)
