"""Tests for plan rendering, diffing, and atomic apply."""

import json
import tempfile
import unittest
from pathlib import Path

from policy_spike.apply import apply_state
from policy_spike.model import parse_policy
from policy_spike.plan import diff_state, load_state_json, render_state, render_state_json

POLICY_A = {
    "version": 1,
    "services": [{"name": "svc", "port": 1, "protocol": "https"}],
    "principals": [{"name": "x", "networks": ["10.0.0.0/24"]}],
    "rules": [{"id": "allow-x", "effect": "allow", "principal": "x", "actions": ["read"]}],
}

POLICY_B = {
    "version": 1,
    "services": [{"name": "svc", "port": 1, "protocol": "https"}],
    "principals": [{"name": "x", "networks": ["10.0.0.0/24"]}],
    "rules": [],  # everything denied now
}


class PlanTests(unittest.TestCase):
    def test_render_is_deterministic(self):
        policy = parse_policy(POLICY_A)
        first = render_state_json(render_state(policy))
        second = render_state_json(render_state(policy))
        self.assertEqual(first, second)

    def test_render_contains_expected_allow(self):
        policy = parse_policy(POLICY_A)
        entries = render_state(policy)
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0].principal, "x")
        self.assertEqual(entries[0].action, "read")

    def test_default_deny_renders_empty(self):
        policy = parse_policy(POLICY_B)
        self.assertEqual(render_state(policy), [])

    def test_diff_detects_additions_and_removals(self):
        old = render_state(parse_policy(POLICY_A))
        new = render_state(parse_policy(POLICY_B))
        plan = diff_state(old, new)
        self.assertEqual(len(plan.removed), 1)
        self.assertEqual(len(plan.added), 0)
        self.assertTrue(plan.changed)

    def test_identical_states_make_empty_plan(self):
        policy = parse_policy(POLICY_A)
        plan = diff_state(render_state(policy), render_state(policy))
        self.assertFalse(plan.changed)
        self.assertEqual(plan.unchanged, len(render_state(policy)))

    def test_state_roundtrip(self):
        policy = parse_policy(POLICY_A)
        text = render_state_json(render_state(policy))
        loaded = load_state_json(text)
        self.assertEqual(loaded, render_state(policy))


class ApplyTests(unittest.TestCase):
    def test_apply_writes_atomically_and_idempotently(self):
        policy = parse_policy(POLICY_A)
        rendered = render_state_json(render_state(policy))
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "nested" / "enforcement.json"
            apply_state(out, rendered)
            self.assertEqual(out.read_text(encoding="utf-8"), rendered)
            # no leftover temp files
            self.assertEqual(list(Path(tmp).rglob(".apply-*")), [])
            # second apply with same content: identical bytes
            apply_state(out, rendered)
            self.assertEqual(out.read_text(encoding="utf-8"), rendered)

    def test_apply_valid_json(self):
        policy = parse_policy(POLICY_A)
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "e.json"
            apply_state(out, render_state_json(render_state(policy)))
            data = json.loads(out.read_text(encoding="utf-8"))
            self.assertIsInstance(data, list)
            self.assertEqual(data[0]["principal"], "x")


if __name__ == "__main__":
    unittest.main()
