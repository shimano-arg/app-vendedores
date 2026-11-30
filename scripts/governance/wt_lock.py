"""CLI helper for worktree reservations.

Usage examples
--------------

    python scripts/governance/wt_lock.py reserve \
        --worktree "C:/.../APP VENDEDORES" \
        --branch feat/foo \
        --agent agent-smith \
        --base-sha 5c364353 \
        --scope index.html,functions/src/x.ts \
        --ttl 7200

    python scripts/governance/wt_lock.py status
    python scripts/governance/wt_lock.py renew --id <uuid> --ttl 3600
    python scripts/governance/wt_lock.py release --id <uuid>
    python scripts/governance/wt_lock.py cleanup [--check-pid]

Exit codes
----------
0 success, 2 conflict, 3 not found, 4 schema mismatch, 1 other errors.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from worktree_reservations import (  # noqa: E402
    DEFAULT_STORE_PATH,
    DEFAULT_TTL_SECONDS,
    ReservationConflict,
    ReservationNotFound,
    SchemaMismatch,
    WorktreeReservationStore,
)


def _print(payload: object) -> None:
    print(json.dumps(payload, indent=2, ensure_ascii=False, default=str))


def _store(args: argparse.Namespace) -> WorktreeReservationStore:
    return WorktreeReservationStore(store_path=args.store)


def cmd_reserve(args: argparse.Namespace) -> int:
    scope = [s for s in (args.scope or "").split(",") if s.strip()]
    store = _store(args)
    try:
        r = store.reserve(
            worktree_path=args.worktree,
            branch=args.branch,
            agent_name=args.agent,
            base_sha=args.base_sha,
            scope_files=scope,
            ttl_seconds=args.ttl,
            notes=args.notes,
        )
    except ReservationConflict as e:
        _print({"ok": False, "error": "CONFLICT", "message": str(e)})
        return 2
    _print({"ok": True, "reservation": r.to_dict()})
    return 0


def cmd_release(args: argparse.Namespace) -> int:
    store = _store(args)
    try:
        store.release(args.id)
    except ReservationNotFound as e:
        _print({"ok": False, "error": "NOT_FOUND", "message": str(e)})
        return 3
    _print({"ok": True, "released": args.id})
    return 0


def cmd_renew(args: argparse.Namespace) -> int:
    store = _store(args)
    try:
        r = store.renew(args.id, ttl_seconds=args.ttl)
    except ReservationNotFound as e:
        _print({"ok": False, "error": "NOT_FOUND", "message": str(e)})
        return 3
    except ReservationConflict as e:
        _print({"ok": False, "error": "EXPIRED", "message": str(e)})
        return 2
    _print({"ok": True, "reservation": r.to_dict()})
    return 0


def cmd_status(args: argparse.Namespace) -> int:
    store = _store(args)
    include_expired = bool(args.all)
    actives = store.list_active(include_expired=include_expired)
    _print(
        {
            "ok": True,
            "store_path": str(store.store_path),
            "count": len(actives),
            "reservations": [r.to_dict() for r in actives],
        }
    )
    return 0


def cmd_cleanup(args: argparse.Namespace) -> int:
    store = _store(args)
    harvested = store.cleanup_expired(check_pid_liveness=bool(args.check_pid))
    _print(
        {
            "ok": True,
            "harvested_count": len(harvested),
            "harvested": [r.to_dict() for r in harvested],
        }
    )
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="wt-lock",
        description="Cooperative worktree reservation CLI.",
    )
    p.add_argument(
        "--store",
        default=DEFAULT_STORE_PATH,
        help="Path to active_reservations.json (defaults to RESPUESTAS/...).",
    )
    sub = p.add_subparsers(dest="cmd", required=True)

    pr = sub.add_parser("reserve", help="Acquire an exclusive reservation.")
    pr.add_argument("--worktree", required=True)
    pr.add_argument("--branch", required=True)
    pr.add_argument("--agent", required=True, help="Human agent name.")
    pr.add_argument("--base-sha", required=True)
    pr.add_argument("--scope", default="", help="Comma-separated file scope hint.")
    pr.add_argument("--ttl", type=int, default=DEFAULT_TTL_SECONDS)
    pr.add_argument("--notes", default=None)
    pr.set_defaults(func=cmd_reserve)

    prel = sub.add_parser("release", help="Release a reservation by id.")
    prel.add_argument("--id", required=True)
    prel.set_defaults(func=cmd_release)

    prn = sub.add_parser("renew", help="Renew an active reservation.")
    prn.add_argument("--id", required=True)
    prn.add_argument("--ttl", type=int, default=DEFAULT_TTL_SECONDS)
    prn.set_defaults(func=cmd_renew)

    pst = sub.add_parser("status", help="List reservations.")
    pst.add_argument("--all", action="store_true", help="Include expired entries.")
    pst.set_defaults(func=cmd_status)

    pcl = sub.add_parser("cleanup", help="Harvest expired reservations.")
    pcl.add_argument(
        "--check-pid",
        action="store_true",
        help="Also harvest same-host reservations with a dead pid.",
    )
    pcl.set_defaults(func=cmd_cleanup)

    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except SchemaMismatch as e:
        _print({"ok": False, "error": "SCHEMA_MISMATCH", "message": str(e)})
        return 4
    except Exception as e:  # pragma: no cover - defensive
        _print({"ok": False, "error": "INTERNAL", "message": str(e)})
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
