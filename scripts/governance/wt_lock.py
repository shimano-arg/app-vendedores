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

Integracion con el orquestador (R8 §12 - 2026-11-30)
-----------------------------------------------------

    python scripts/governance/wt_lock.py check-path --path "C:/.../wt1"

Devuelve JSON con `conflict` (bool) + `reservation` (si hay). Permite que
un hook PreToolUse de Claude Code (ver .claude/hooks/) consulte si un
worktree esta reservado ANTES de que un subagente invoque `git worktree
add` sobre esa ruta. Exit 0 = no conflicto (proceder), 2 = conflicto.

    python scripts/governance/wt_lock.py parse-worktree-cmd --command "git worktree add ../foo branch"

Parsea el string de un comando git y extrae path+branch si matchea
`git worktree add`. Util para que el hook PowerShell detecte el patron
en comandos Bash arbitrarios. Exit 0 = parsed OK, 10 = no match.

Exit codes
----------
0 success, 2 conflict, 3 not found, 4 schema mismatch, 10 no-match, 1 other errors.
"""

from __future__ import annotations

import argparse
import json
import re
import shlex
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


def _parse_worktree_add(command: str) -> dict | None:
    """Parse a shell command string. If it matches ``git worktree add``,
    return ``{"path": str, "branch": str|None, "detached": bool}``.

    Covers the common forms used by orchestrators and humans:

        git worktree add <path>
        git worktree add <path> <commit-ish>
        git worktree add -b <branch> <path> [<commit-ish>]
        git worktree add -B <branch> <path> [<commit-ish>]
        git worktree add --detach <path> [<commit-ish>]
        git worktree add --track -b <branch> <path> <remote-ref>
        git worktree add -f <path> <commit-ish>

    Returns ``None`` if the command is not a ``git worktree add``.

    The parser deliberately uses ``shlex`` so quoted paths with spaces work
    on both POSIX and Windows:

        git worktree add "C:/x y/wt1" feat/foo
    """
    if not command:
        return None
    try:
        # posix=True handles POSIX-style quoting. For Windows paths we
        # normalize backslashes down the line.
        tokens = shlex.split(command, posix=True)
    except ValueError:
        return None
    if len(tokens) < 3:
        return None
    # Trim leading env assignments / helpers (``CMD=1 git worktree add ...``).
    while tokens and "=" in tokens[0] and not tokens[0].startswith("-"):
        if re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", tokens[0]):
            tokens = tokens[1:]
        else:
            break
    if len(tokens) < 3:
        return None
    if tokens[0] != "git":
        return None
    # Skip git-global flags like ``git -C <dir> worktree add ...``.
    i = 1
    while i < len(tokens) and tokens[i].startswith("-"):
        # Flags with an argument that we should skip over (very small set).
        if tokens[i] in ("-C", "--git-dir", "--work-tree", "-c"):
            i += 2
        else:
            i += 1
    if i >= len(tokens) or tokens[i] != "worktree":
        return None
    i += 1
    if i >= len(tokens) or tokens[i] != "add":
        return None
    i += 1
    # Remaining tokens: flags + positional path + optional commit-ish.
    branch: str | None = None
    detached = False
    positional: list[str] = []
    while i < len(tokens):
        t = tokens[i]
        if t in ("-b", "-B"):
            if i + 1 >= len(tokens):
                return None
            branch = tokens[i + 1]
            i += 2
            continue
        if t == "--detach":
            detached = True
            i += 1
            continue
        if t in ("-f", "--force", "--track", "--no-track", "--guess-remote",
                 "--no-guess-remote", "--lock", "--quiet", "-q"):
            i += 1
            continue
        if t.startswith("--lock="):
            i += 1
            continue
        if t.startswith("-"):
            # Unknown flag with possible argument. Best effort: skip just this token.
            i += 1
            continue
        positional.append(t)
        i += 1
    if not positional:
        return None
    path = positional[0]
    # If -b/-B wasn't present and we have 2 positionals, the second is
    # commit-ish (not a branch). git worktree add also accepts
    # "git worktree add <path> <branch>" where the branch is already existing,
    # so that second positional IS a branch name. We record it in `branch`
    # when branch is still None.
    if branch is None and len(positional) >= 2 and not detached:
        branch = positional[1]
    return {
        "path": path,
        "branch": branch,
        "detached": detached,
    }


def cmd_parse_worktree_cmd(args: argparse.Namespace) -> int:
    parsed = _parse_worktree_add(args.command)
    if parsed is None:
        _print({"ok": False, "error": "NO_MATCH", "command": args.command})
        return 10
    _print({"ok": True, "parsed": parsed})
    return 0


def cmd_check_path(args: argparse.Namespace) -> int:
    """Check if a path has an active reservation.

    Returns exit 0 if free, 2 if conflict. Used by the Claude Code pre-tool-use
    hook before letting a subagent run ``git worktree add``.
    """
    store = _store(args)
    try:
        # If --branch was not provided, we iterate through all reservations
        # for the normalized path.
        actives = store.list_active()
    except SchemaMismatch as e:
        _print({"ok": False, "error": "SCHEMA_MISMATCH", "message": str(e)})
        return 4

    # Normalize path the same way the store does.
    from worktree_reservations import _normalize_path  # noqa: WPS450

    target = _normalize_path(args.path)
    conflicts = []
    for r in actives:
        if _normalize_path(r.worktree_path) != target:
            continue
        if args.branch and r.branch != args.branch:
            continue
        # Own-agent allowance: if --agent-id provided and matches, not a conflict.
        if args.agent_id and r.agent_id == args.agent_id:
            continue
        conflicts.append(r.to_dict())
    if conflicts:
        _print(
            {
                "ok": False,
                "error": "CONFLICT",
                "path": args.path,
                "conflicts": conflicts,
            }
        )
        return 2
    _print({"ok": True, "path": args.path, "conflicts": []})
    return 0


def cmd_check_command(args: argparse.Namespace) -> int:
    """Parse a command string + check-path in one call.

    Returns:
        0 if the command is NOT a ``git worktree add``, OR it is but the path
            has no active reservation (proceed).
        2 if the command IS ``git worktree add`` and the path is reserved.
        10 if the command was supposed to be parseable but is malformed.

    Used by hooks that receive arbitrary ``command`` strings and want a
    one-shot decision.
    """
    parsed = _parse_worktree_add(args.command)
    if parsed is None:
        # Not a worktree add at all -> free pass.
        _print({"ok": True, "parsed": None, "action": "not_worktree_add"})
        return 0
    # Patch args for cmd_check_path.
    args.path = parsed["path"]
    args.branch = parsed["branch"]
    return cmd_check_path(args)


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

    # ----- Orchestrator integration (R8 §12, 2026-11-30) -----
    ppw = sub.add_parser(
        "parse-worktree-cmd",
        help="Parse a shell command. Return parsed {path,branch,detached} "
        "when it is a ``git worktree add``. Exit 10 if no match.",
    )
    ppw.add_argument(
        "--command",
        required=True,
        help="Full shell command string (pass with single quotes to preserve).",
    )
    ppw.set_defaults(func=cmd_parse_worktree_cmd)

    pcp = sub.add_parser(
        "check-path",
        help="Check if a worktree path has an active reservation. "
        "Exit 2 on conflict.",
    )
    pcp.add_argument("--path", required=True, help="Absolute path to check.")
    pcp.add_argument(
        "--branch",
        default=None,
        help="Optional: restrict check to a specific branch.",
    )
    pcp.add_argument(
        "--agent-id",
        default=None,
        help=(
            "Optional: if the matching reservation belongs to this agent_id,"
            " not treated as a conflict (own-agent allowance)."
        ),
    )
    pcp.set_defaults(func=cmd_check_path)

    pcc = sub.add_parser(
        "check-command",
        help="One-shot: parse a command string AND check-path. "
        "Exit 0 if safe to execute, 2 on conflict.",
    )
    pcc.add_argument(
        "--command",
        required=True,
        help="Full shell command string. Non-``git worktree add`` -> exit 0.",
    )
    pcc.add_argument(
        "--agent-id",
        default=None,
        help="Optional own-agent allowance.",
    )
    pcc.set_defaults(func=cmd_check_command)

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
