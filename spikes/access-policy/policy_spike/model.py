"""Policy document model: parsing and validation.

The policy document is plain JSON. Validation is strict on purpose: a spike
that accepts anything teaches nothing about what the real format must reject.
"""

from __future__ import annotations

import ipaddress
import json
from dataclasses import dataclass, field
from typing import Any

POLICY_VERSION = 1
EFFECTS = ("allow", "deny")
EXPOSURES = ("public", "private")


class PolicyError(ValueError):
    """Raised when a policy document is invalid."""


@dataclass(frozen=True)
class Service:
    name: str
    port: int
    protocol: str
    exposure: str


@dataclass(frozen=True)
class Principal:
    name: str
    groups: tuple[str, ...]
    networks: tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...]


@dataclass(frozen=True)
class Rule:
    id: str
    effect: str
    # None means "matches every principal".
    principal: str | None
    # None means "matches every service".
    service: str | None
    # Empty tuple means "any action".
    actions: tuple[str, ...]
    # None means source "*"; otherwise a network the source must belong to.
    source: ipaddress.IPv4Network | ipaddress.IPv6Network | None
    priority: int


@dataclass(frozen=True)
class Policy:
    version: int
    services: tuple[Service, ...]
    principals: tuple[Principal, ...]
    rules: tuple[Rule, ...] = field(default=())

    def service(self, name: str) -> Service | None:
        return next((s for s in self.services if s.name == name), None)

    def principal(self, name: str) -> Principal | None:
        return next((p for p in self.principals if p.name == name), None)


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise PolicyError(message)


def _parse_network(value: str, where: str) -> ipaddress.IPv4Network | ipaddress.IPv6Network:
    try:
        return ipaddress.ip_network(value, strict=True)
    except ValueError as exc:
        raise PolicyError(f"{where}: invalid network {value!r}: {exc}") from exc


def parse_policy(document: str | dict) -> Policy:
    """Parse and validate a policy from a JSON string or an already-decoded dict."""
    if isinstance(document, str):
        try:
            document = json.loads(document)
        except json.JSONDecodeError as exc:
            raise PolicyError(f"invalid JSON: {exc}") from exc
    _require(isinstance(document, dict), "policy must be a JSON object")

    version = document.get("version")
    _require(version == POLICY_VERSION, f"unsupported version {version!r} (expected {POLICY_VERSION})")

    services = tuple(_parse_service(item, i) for i, item in enumerate(document.get("services", [])))
    _require(bool(services), "policy must declare at least one service")
    names = [s.name for s in services]
    _require(len(names) == len(set(names)), "duplicate service name")

    principals = tuple(_parse_principal(item, i) for i, item in enumerate(document.get("principals", [])))
    pnames = [p.name for p in principals]
    _require(len(pnames) == len(set(pnames)), "duplicate principal name")

    rules = tuple(_parse_rule(item, i) for i, item in enumerate(document.get("rules", [])))
    rids = [r.id for r in rules]
    _require(len(rids) == len(set(rids)), "duplicate rule id")

    service_names = set(names)
    principal_names = set(pnames) | {g for p in principals for g in p.groups}
    for rule in rules:
        _require(rule.effect in EFFECTS, f"rule {rule.id}: unknown effect {rule.effect!r}")
        _require(
            rule.service is None or rule.service in service_names,
            f"rule {rule.id}: unknown service {rule.service!r}",
        )
        _require(
            rule.principal is None or rule.principal in principal_names,
            f"rule {rule.id}: unknown principal or group {rule.principal!r}",
        )

    return Policy(version=version, services=services, principals=principals, rules=rules)


def _parse_service(item: Any, index: int) -> Service:
    _require(isinstance(item, dict), f"services[{index}] must be an object")
    name = item.get("name")
    _require(isinstance(name, str) and name, f"services[{index}]: name required")
    port = item.get("port")
    _require(isinstance(port, int) and 1 <= port <= 65535, f"services[{index}]: port must be 1-65535")
    protocol = item.get("protocol")
    _require(isinstance(protocol, str) and protocol, f"services[{index}]: protocol required")
    exposure = item.get("exposure", "private")
    _require(exposure in EXPOSURES, f"services[{index}]: exposure must be one of {EXPOSURES}")
    return Service(name=name, port=port, protocol=protocol, exposure=exposure)


def _parse_principal(item: Any, index: int) -> Principal:
    _require(isinstance(item, dict), f"principals[{index}] must be an object")
    name = item.get("name")
    _require(isinstance(name, str) and name, f"principals[{index}]: name required")
    groups = item.get("groups", [])
    _require(isinstance(groups, list) and all(isinstance(g, str) and g for g in groups),
             f"principals[{index}]: groups must be a list of non-empty strings")
    networks = tuple(
        _parse_network(n, f"principals[{index}]") for n in item.get("networks", [])
    )
    return Principal(name=name, groups=tuple(groups), networks=networks)


def _parse_rule(item: Any, index: int) -> Rule:
    _require(isinstance(item, dict), f"rules[{index}] must be an object")
    rid = item.get("id")
    _require(isinstance(rid, str) and rid, f"rules[{index}]: id required")
    effect = item.get("effect")
    _require(effect in EFFECTS, f"rule {rid}: effect must be 'allow' or 'deny'")
    principal = item.get("principal")
    _require(principal is None or (isinstance(principal, str) and principal),
             f"rule {rid}: principal must be a string or omitted")
    service = item.get("service")
    _require(service is None or (isinstance(service, str) and service),
             f"rule {rid}: service must be a string or omitted")
    actions = item.get("actions", [])
    _require(isinstance(actions, list) and all(isinstance(a, str) and a for a in actions),
             f"rule {rid}: actions must be a list of non-empty strings")
    source = item.get("source")
    if source is None or source == "*":
        parsed_source: ipaddress.IPv4Network | ipaddress.IPv6Network | None = None
    elif isinstance(source, str):
        parsed_source = _parse_network(source, f"rule {rid}")
    else:
        raise PolicyError(f"rule {rid}: source must be a CIDR string or '*'")
    priority = item.get("priority", 0)
    _require(isinstance(priority, int), f"rule {rid}: priority must be an integer")
    return Rule(
        id=rid,
        effect=effect,
        principal=principal,
        service=service,
        actions=tuple(actions),
        source=parsed_source,
        priority=priority,
    )
