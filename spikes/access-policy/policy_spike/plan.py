"""Plan: rendered enforcement state and diff.

The rendered enforcement state is the set of effective allow entries for the
declared matrix (principal x service x action x principal network). It is
sorted and JSON-serialized deterministically, so plans are diffable and
stable across runs.
"""

from __future__ import annotations

import json
from dataclasses import dataclass

from .evaluate import decide
from .model import Policy

# Actions considered when rendering; extend as the model grows.
RENDER_ACTIONS = ("read", "admin")


@dataclass(frozen=True)
class AllowEntry:
    principal: str
    service: str
    action: str
    network: str

    def as_dict(self) -> dict:
        return {
            "principal": self.principal,
            "service": self.service,
            "action": self.action,
            "network": self.network,
        }


def _entry_key(entry: AllowEntry) -> tuple:
    return (entry.principal, entry.service, entry.action, entry.network)


def render_state(policy: Policy) -> list[AllowEntry]:
    entries: dict[tuple, AllowEntry] = {}
    for principal in policy.principals:
        for service in policy.services:
            for action in RENDER_ACTIONS:
                for network in principal.networks:
                    decision = decide(policy, principal, service.name, action, source=str(network.network_address))
                    if decision.allowed:
                        entry = AllowEntry(
                            principal=principal.name,
                            service=service.name,
                            action=action,
                            network=str(network),
                        )
                        entries[_entry_key(entry)] = entry
    return sorted(entries.values(), key=_entry_key)


def render_state_json(state: list[AllowEntry]) -> str:
    return json.dumps([e.as_dict() for e in state], indent=2, sort_keys=True) + "\n"


@dataclass(frozen=True)
class Plan:
    added: tuple[AllowEntry, ...]
    removed: tuple[AllowEntry, ...]
    unchanged: int

    @property
    def changed(self) -> bool:
        return bool(self.added or self.removed)

    def summary(self) -> str:
        lines = [f"plan: +{len(self.added)} added, -{len(self.removed)} removed, {self.unchanged} unchanged"]
        for e in self.added:
            lines.append(f"  + {e.principal} {e.action} {e.service} from {e.network}")
        for e in self.removed:
            lines.append(f"  - {e.principal} {e.action} {e.service} from {e.network}")
        return "\n".join(lines)


def diff_state(old: list[AllowEntry], new: list[AllowEntry]) -> Plan:
    old_keys = {_entry_key(e): e for e in old}
    new_keys = {_entry_key(e): e for e in new}
    added = tuple(new_keys[k] for k in sorted(new_keys.keys() - old_keys.keys()))
    removed = tuple(old_keys[k] for k in sorted(old_keys.keys() - new_keys.keys()))
    unchanged = len(set(old_keys) & set(new_keys))
    return Plan(added=added, removed=removed, unchanged=unchanged)


def load_state_json(text: str) -> list[AllowEntry]:
    data = json.loads(text)
    if not isinstance(data, list):
        raise ValueError("state must be a JSON array")
    return [
        AllowEntry(
            principal=item["principal"],
            service=item["service"],
            action=item["action"],
            network=item["network"],
        )
        for item in data
    ]
