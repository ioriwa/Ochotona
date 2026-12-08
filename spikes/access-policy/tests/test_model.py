"""Tests for policy parsing and validation."""

import unittest

from policy_spike.model import PolicyError, parse_policy

MINIMAL = {
    "version": 1,
    "services": [{"name": "svc", "port": 8080, "protocol": "https"}],
    "principals": [{"name": "alice", "groups": ["devs"], "networks": ["10.0.0.0/8"]}],
    "rules": [],
}


class ParseTests(unittest.TestCase):
    def test_minimal_policy_parses(self):
        policy = parse_policy(MINIMAL)
        self.assertEqual(policy.version, 1)
        self.assertEqual(policy.services[0].name, "svc")
        self.assertEqual(policy.principals[0].groups, ("devs",))

    def test_invalid_json_rejected(self):
        with self.assertRaises(PolicyError):
            parse_policy("{not json")

    def test_wrong_version_rejected(self):
        doc = dict(MINIMAL, version=2)
        with self.assertRaises(PolicyError):
            parse_policy(doc)

    def test_missing_services_rejected(self):
        doc = {k: v for k, v in MINIMAL.items() if k != "services"}
        with self.assertRaises(PolicyError):
            parse_policy(doc)

    def test_duplicate_service_names_rejected(self):
        doc = dict(MINIMAL, services=MINIMAL["services"] * 2)
        with self.assertRaises(PolicyError):
            parse_policy(doc)

    def test_bad_port_rejected(self):
        doc = dict(MINIMAL, services=[{"name": "svc", "port": 0, "protocol": "https"}])
        with self.assertRaises(PolicyError):
            parse_policy(doc)

    def test_unknown_effect_rejected(self):
        doc = dict(MINIMAL, rules=[{"id": "r1", "effect": "maybe"}])
        with self.assertRaises(PolicyError):
            parse_policy(doc)

    def test_unknown_service_in_rule_rejected(self):
        doc = dict(MINIMAL, rules=[{"id": "r1", "effect": "allow", "service": "ghost"}])
        with self.assertRaises(PolicyError):
            parse_policy(doc)

    def test_unknown_principal_in_rule_rejected(self):
        doc = dict(MINIMAL, rules=[{"id": "r1", "effect": "allow", "principal": "ghost"}])
        with self.assertRaises(PolicyError):
            parse_policy(doc)

    def test_group_as_rule_principal_accepted(self):
        doc = dict(MINIMAL, rules=[{"id": "r1", "effect": "allow", "principal": "devs"}])
        parse_policy(doc)  # must not raise

    def test_duplicate_rule_ids_rejected(self):
        doc = dict(MINIMAL, rules=[
            {"id": "r1", "effect": "allow"},
            {"id": "r1", "effect": "deny"},
        ])
        with self.assertRaises(PolicyError):
            parse_policy(doc)

    def test_invalid_source_cidr_rejected(self):
        doc = dict(MINIMAL, rules=[{"id": "r1", "effect": "allow", "source": "not-a-cidr"}])
        with self.assertRaises(PolicyError):
            parse_policy(doc)


if __name__ == "__main__":
    unittest.main()
