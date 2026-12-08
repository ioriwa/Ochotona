"""Tests for evaluation semantics."""

import unittest

from policy_spike.evaluate import decide
from policy_spike.model import parse_policy

POLICY = {
    "version": 1,
    "services": [
        {"name": "grafana", "port": 3000, "protocol": "https"},
        {"name": "wiki", "port": 8090, "protocol": "https"},
    ],
    "principals": [
        {"name": "alice", "groups": ["admins", "devs"], "networks": ["192.168.10.0/24"]},
        {"name": "bob", "groups": ["devs"], "networks": ["10.20.0.0/16"]},
        {"name": "carol", "groups": ["viewers"], "networks": ["10.20.0.0/16"]},
    ],
    "rules": [
        {"id": "allow-admins", "effect": "allow", "principal": "admins",
         "service": "grafana", "actions": ["admin"], "source": "192.168.10.0/24", "priority": 100},
        {"id": "allow-devs-read", "effect": "allow", "principal": "devs",
         "service": "grafana", "actions": ["read"], "priority": 50},
        {"id": "deny-devs-write-any", "effect": "deny", "principal": "devs",
         "service": "grafana", "actions": ["admin"], "priority": 10},
        {"id": "catch-all-deny", "effect": "deny", "priority": 0},
    ],
}


class EvaluateTests(unittest.TestCase):
    def setUp(self):
        self.policy = parse_policy(POLICY)
        self.alice = self.policy.principal("alice")
        self.bob = self.policy.principal("bob")
        self.carol = self.policy.principal("carol")

    def test_default_deny_without_rules(self):
        policy = parse_policy({
            "version": 1,
            "services": [{"name": "svc", "port": 1, "protocol": "https"}],
            "principals": [{"name": "x"}],
        })
        decision = decide(policy, policy.principal("x"), "svc", "read")
        self.assertFalse(decision.allowed)
        self.assertIsNone(decision.matched_rule)
        self.assertIn("default-deny", decision.reason)

    def test_group_rule_allows_member(self):
        decision = decide(self.policy, self.alice, "grafana", "admin", source="192.168.10.5")
        self.assertTrue(decision.allowed)
        self.assertEqual(decision.matched_rule, "allow-admins")

    def test_source_scoped_rule_denies_outside_network(self):
        # alice is admin but sources from outside the LAN: priority-100 rule
        # does not match; devs deny rule does not cover read; no allow for
        # read from admins... fall through to default-deny via catch-all.
        decision = decide(self.policy, self.alice, "grafana", "admin", source="172.16.0.1")
        self.assertFalse(decision.allowed)

    def test_missing_source_cannot_satisfy_network_rule(self):
        decision = decide(self.policy, self.alice, "grafana", "admin", source=None)
        self.assertFalse(decision.allowed)

    def test_higher_priority_wins(self):
        # deny-devs-write-any (prio 10) vs no other admin allow from bob's net
        decision = decide(self.policy, self.bob, "grafana", "admin", source="10.20.0.9")
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.matched_rule, "deny-devs-write-any")

    def test_deny_beats_allow_at_equal_priority(self):
        policy = parse_policy({
            "version": 1,
            "services": [{"name": "svc", "port": 1, "protocol": "https"}],
            "principals": [{"name": "x"}],
            "rules": [
                {"id": "b-allow", "effect": "allow", "principal": "x"},
                {"id": "a-deny", "effect": "deny", "principal": "x"},
            ],
        })
        decision = decide(policy, policy.principal("x"), "svc", "read")
        self.assertFalse(decision.allowed)
        self.assertEqual(decision.matched_rule, "a-deny")

    def test_tie_break_by_id_is_deterministic(self):
        # Two allows at equal priority: order in document must not matter.
        doc_a = {
            "version": 1,
            "services": [{"name": "svc", "port": 1, "protocol": "https"}],
            "principals": [{"name": "x"}],
            "rules": [
                {"id": "z-allow", "effect": "allow", "principal": "x", "priority": 5},
                {"id": "y-allow", "effect": "allow", "principal": "x", "priority": 5},
            ],
        }
        doc_b = dict(doc_a, rules=list(reversed(doc_a["rules"])))
        d1 = decide(parse_policy(doc_a), parse_policy(doc_a).principal("x"), "svc", "read")
        d2 = decide(parse_policy(doc_b), parse_policy(doc_b).principal("x"), "svc", "read")
        self.assertEqual(d1.matched_rule, d2.matched_rule)
        self.assertEqual(d1.matched_rule, "y-allow")

    def test_action_not_listed_does_not_match(self):
        decision = decide(self.policy, self.alice, "grafana", "delete", source="192.168.10.5")
        self.assertFalse(decision.allowed)

    def test_empty_actions_means_any_action(self):
        policy = parse_policy({
            "version": 1,
            "services": [{"name": "svc", "port": 1, "protocol": "https"}],
            "principals": [{"name": "x"}],
            "rules": [{"id": "r", "effect": "allow", "principal": "x"}],
        })
        for action in ("read", "write", "anything"):
            self.assertTrue(decide(policy, policy.principal("x"), "svc", action).allowed)


if __name__ == "__main__":
    unittest.main()
