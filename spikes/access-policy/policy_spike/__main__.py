"""CLI for the access policy spike: evaluate | plan | apply.

Local-only. Exit codes: 0 ok, 2 policy/state error.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from .apply import apply_state
from .evaluate import decide
from .model import PolicyError, parse_policy
from .plan import diff_state, load_state_json, render_state, render_state_json


def _read_policy(path: str) -> str:
    return Path(path).read_text(encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="policy_spike", description="Access policy spike (exploratory, local-only)")
    sub = parser.add_subparsers(dest="command", required=True)

    ev = sub.add_parser("evaluate", help="decide one access question")
    ev.add_argument("--policy", required=True)
    ev.add_argument("--principal", required=True)
    ev.add_argument("--service", required=True)
    ev.add_argument("--action", required=True)
    ev.add_argument("--source")

    pl = sub.add_parser("plan", help="show diff between applied state and rendered state")
    pl.add_argument("--policy", required=True)
    pl.add_argument("--state", help="previously applied state JSON (default: empty)")

    ap = sub.add_parser("apply", help="write rendered enforcement state locally")
    ap.add_argument("--policy", required=True)
    ap.add_argument("--state", help="previously applied state JSON (default: empty)")
    ap.add_argument("--out", required=True, help="output file for the rendered state")

    args = parser.parse_args(argv)

    try:
        policy = parse_policy(_read_policy(args.policy))
    except PolicyError as exc:
        print(f"policy error: {exc}", file=sys.stderr)
        return 2

    if args.command == "evaluate":
        principal = policy.principal(args.principal)
        if principal is None:
            print(f"unknown principal {args.principal!r}", file=sys.stderr)
            return 2
        decision = decide(policy, principal, args.service, args.action, source=args.source)
        print(f"{'ALLOW' if decision.allowed else 'DENY'}: {decision.reason}")
        return 0

    if args.state:
        old = load_state_json(Path(args.state).read_text(encoding="utf-8"))
    else:
        old = []
    new = render_state(policy)
    plan = diff_state(old, new)

    if args.command == "plan":
        print(plan.summary())
        return 0

    # apply
    apply_state(args.out, render_state_json(new))
    print(plan.summary())
    print(f"applied rendered state to {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
