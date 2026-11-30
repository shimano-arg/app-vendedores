"""Orchestrator integration tests for ``worktree_reservations`` (F2.3 - R8 §12).

Cubre la integracion del API de reservas con el patron del orquestador Claude
Code (hooks PreToolUse). Tests:

  - **CLI parse-worktree-cmd**: parser de comandos `git worktree add`.
  - **CLI check-path**: deteccion de conflictos por path.
  - **CLI check-command**: parse + check en una sola llamada.
  - **Own-agent allowance**: mismo agente puede re-reservar sin conflicto.
  - **Multi-proceso real**: `multiprocessing.Pool` con N workers compitiendo
    por la misma reservation demuestra exclusion mutua real (no threading
    simulado dentro del mismo proceso).
  - **Subprocess bridge**: CLI invocado desde subprocess devuelve exit codes
    estables (0 free, 2 conflict, 10 no-match) para consumo por hooks
    PowerShell.

Convencion Python del repo (C9-D4 2026-11-03): stdlib only, sin red ni
credenciales. Correr con:

    python3 tests/python/test_worktree_orchestrator_integration.py
"""
from __future__ import annotations

import json
import multiprocessing as mp
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts" / "governance"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

from worktree_reservations import (  # noqa: E402
    ReservationConflict,
    WorktreeReservationStore,
)

CLI_PATH = str(SCRIPTS / "wt_lock.py")


# ---------------------------------------------------------------------------
# CLI helpers
# ---------------------------------------------------------------------------
def _run_cli(args, store_path=None, check=False, timeout=20):
    """Invoke wt_lock.py as subprocess. Returns CompletedProcess."""
    cmd = [sys.executable, CLI_PATH]
    if store_path:
        cmd.extend(["--store", str(store_path)])
    cmd.extend(args)
    return subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=timeout,
        check=check,
    )


# ---------------------------------------------------------------------------
# CLI tests: parse-worktree-cmd
# ---------------------------------------------------------------------------
class ParseWorktreeCmdTests(unittest.TestCase):
    """CLI subcommand that parses shell strings. Used by hooks to detect
    `git worktree add` operations in arbitrary `command` strings."""

    def test_simple_add_positional(self):
        r = _run_cli(
            ["parse-worktree-cmd", "--command", "git worktree add ../foo feat/bar"]
        )
        self.assertEqual(r.returncode, 0, msg=r.stderr)
        data = json.loads(r.stdout)
        self.assertTrue(data["ok"])
        self.assertEqual(data["parsed"]["path"], "../foo")
        self.assertEqual(data["parsed"]["branch"], "feat/bar")
        self.assertFalse(data["parsed"]["detached"])

    def test_add_with_b_flag(self):
        r = _run_cli(
            ["parse-worktree-cmd", "--command", "git worktree add -b feat/bar ../foo"]
        )
        self.assertEqual(r.returncode, 0, msg=r.stderr)
        data = json.loads(r.stdout)
        self.assertEqual(data["parsed"]["branch"], "feat/bar")
        self.assertEqual(data["parsed"]["path"], "../foo")

    def test_add_detach(self):
        r = _run_cli(
            [
                "parse-worktree-cmd",
                "--command",
                "git worktree add --detach ../foo HEAD",
            ]
        )
        self.assertEqual(r.returncode, 0, msg=r.stderr)
        data = json.loads(r.stdout)
        self.assertTrue(data["parsed"]["detached"])
        # In detached mode, second positional is commit-ish (HEAD), not branch.
        self.assertIsNone(data["parsed"]["branch"])

    def test_add_with_quoted_path(self):
        """Paths with spaces must survive shlex parsing (Windows friendly)."""
        r = _run_cli(
            [
                "parse-worktree-cmd",
                "--command",
                'git worktree add "/tmp/x y/wt1" feat/bar',
            ]
        )
        self.assertEqual(r.returncode, 0, msg=r.stderr)
        data = json.loads(r.stdout)
        self.assertEqual(data["parsed"]["path"], "/tmp/x y/wt1")

    def test_add_with_global_flag(self):
        """git -C <dir> worktree add ..."""
        r = _run_cli(
            [
                "parse-worktree-cmd",
                "--command",
                "git -C /repo worktree add ../foo feat/bar",
            ]
        )
        self.assertEqual(r.returncode, 0, msg=r.stderr)
        data = json.loads(r.stdout)
        self.assertEqual(data["parsed"]["path"], "../foo")
        self.assertEqual(data["parsed"]["branch"], "feat/bar")

    def test_add_with_force_flag(self):
        r = _run_cli(
            [
                "parse-worktree-cmd",
                "--command",
                "git worktree add -f ../foo feat/bar",
            ]
        )
        self.assertEqual(r.returncode, 0, msg=r.stderr)
        data = json.loads(r.stdout)
        self.assertEqual(data["parsed"]["branch"], "feat/bar")

    def test_not_worktree_add(self):
        r = _run_cli(
            ["parse-worktree-cmd", "--command", "git push origin main"]
        )
        self.assertEqual(r.returncode, 10)
        data = json.loads(r.stdout)
        self.assertFalse(data["ok"])
        self.assertEqual(data["error"], "NO_MATCH")

    def test_worktree_list_not_matched(self):
        """`git worktree list` is NOT `git worktree add`."""
        r = _run_cli(
            ["parse-worktree-cmd", "--command", "git worktree list"]
        )
        self.assertEqual(r.returncode, 10)

    def test_worktree_remove_not_matched(self):
        r = _run_cli(
            ["parse-worktree-cmd", "--command", "git worktree remove ../foo"]
        )
        self.assertEqual(r.returncode, 10)

    def test_empty_command(self):
        r = _run_cli(["parse-worktree-cmd", "--command", ""])
        self.assertEqual(r.returncode, 10)

    def test_malformed_quotes(self):
        """Comando con quotes rotos -> NO_MATCH, no crash."""
        r = _run_cli(
            ["parse-worktree-cmd", "--command", 'git worktree add "unclosed']
        )
        # shlex falla -> parsed None -> NO_MATCH
        self.assertEqual(r.returncode, 10)


# ---------------------------------------------------------------------------
# CLI tests: check-path
# ---------------------------------------------------------------------------
class CheckPathCliTests(unittest.TestCase):
    """CLI check-path para que hooks puedan consultar reservas por path."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.store_path = Path(self._tmp.name) / "res.json"

    def tearDown(self):
        self._tmp.cleanup()

    def _reserve(self, path, branch, agent="test"):
        """Reserve via API (not CLI) for faster setUp."""
        store = WorktreeReservationStore(store_path=str(self.store_path))
        return store.reserve(
            worktree_path=path,
            branch=branch,
            agent_name=agent,
            base_sha="abc123",
            ttl_seconds=3600,
        )

    def test_no_reservations_exit_0(self):
        r = _run_cli(
            ["check-path", "--path", "C:/does-not-exist"],
            store_path=self.store_path,
        )
        self.assertEqual(r.returncode, 0, msg=r.stderr)
        data = json.loads(r.stdout)
        self.assertTrue(data["ok"])
        self.assertEqual(data["conflicts"], [])

    def test_conflict_exit_2(self):
        self._reserve("C:/test-wt", "feat/a")
        r = _run_cli(
            ["check-path", "--path", "C:/test-wt"],
            store_path=self.store_path,
        )
        self.assertEqual(r.returncode, 2, msg=r.stderr)
        data = json.loads(r.stdout)
        self.assertFalse(data["ok"])
        self.assertEqual(data["error"], "CONFLICT")
        self.assertEqual(len(data["conflicts"]), 1)

    def test_conflict_scoped_by_branch(self):
        """Si pasamos --branch que no matchea la reservation, no es conflicto."""
        self._reserve("C:/test-wt", "feat/a")
        r = _run_cli(
            [
                "check-path",
                "--path",
                "C:/test-wt",
                "--branch",
                "feat/b",  # distinto
            ],
            store_path=self.store_path,
        )
        self.assertEqual(r.returncode, 0, msg=r.stderr)

    def test_conflict_same_branch(self):
        self._reserve("C:/test-wt", "feat/a")
        r = _run_cli(
            [
                "check-path",
                "--path",
                "C:/test-wt",
                "--branch",
                "feat/a",
            ],
            store_path=self.store_path,
        )
        self.assertEqual(r.returncode, 2, msg=r.stderr)

    def test_own_agent_allowance(self):
        """Si --agent-id matchea la reservation existente, no es conflicto."""
        reservation = self._reserve("C:/test-wt", "feat/a")
        r = _run_cli(
            [
                "check-path",
                "--path",
                "C:/test-wt",
                "--agent-id",
                reservation.agent_id,
            ],
            store_path=self.store_path,
        )
        self.assertEqual(r.returncode, 0, msg=r.stderr)
        data = json.loads(r.stdout)
        self.assertEqual(data["conflicts"], [])

    def test_other_agent_still_conflicts(self):
        self._reserve("C:/test-wt", "feat/a")
        r = _run_cli(
            [
                "check-path",
                "--path",
                "C:/test-wt",
                "--agent-id",
                "some-unrelated-uuid",
            ],
            store_path=self.store_path,
        )
        self.assertEqual(r.returncode, 2, msg=r.stderr)

    def test_case_insensitive_windows_path(self):
        r"""C:/x and c:/X must collapse to the same reservation key."""
        self._reserve("C:/test-wt", "feat/a")
        r = _run_cli(
            ["check-path", "--path", "c:/TEST-wt"],
            store_path=self.store_path,
        )
        # On Windows: case-insensitive normalization -> CONFLICT.
        # On POSIX:   case-sensitive -> no conflict.
        expected = 2 if os.name == "nt" else 0
        self.assertEqual(r.returncode, expected, msg=r.stderr)


# ---------------------------------------------------------------------------
# CLI tests: check-command (one-shot)
# ---------------------------------------------------------------------------
class CheckCommandCliTests(unittest.TestCase):
    """One-shot combo: parse + check-path. Used by Claude Code pre-tool-use
    hooks that get raw command strings."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.store_path = Path(self._tmp.name) / "res.json"

    def tearDown(self):
        self._tmp.cleanup()

    def _reserve(self, path, branch):
        store = WorktreeReservationStore(store_path=str(self.store_path))
        return store.reserve(
            worktree_path=path,
            branch=branch,
            agent_name="existing-agent",
            base_sha="deadbeef",
            ttl_seconds=3600,
        )

    def test_non_worktree_cmd_passes(self):
        r = _run_cli(
            [
                "check-command",
                "--command",
                "git push origin main",
            ],
            store_path=self.store_path,
        )
        self.assertEqual(r.returncode, 0, msg=r.stderr)
        data = json.loads(r.stdout)
        self.assertEqual(data["action"], "not_worktree_add")

    def test_worktree_add_no_conflict_passes(self):
        r = _run_cli(
            [
                "check-command",
                "--command",
                "git worktree add C:/free-wt feat/foo",
            ],
            store_path=self.store_path,
        )
        self.assertEqual(r.returncode, 0, msg=r.stderr)

    def test_worktree_add_with_conflict_blocks(self):
        self._reserve("C:/busy-wt", "feat/foo")
        r = _run_cli(
            [
                "check-command",
                "--command",
                "git worktree add C:/busy-wt feat/foo",
            ],
            store_path=self.store_path,
        )
        self.assertEqual(r.returncode, 2, msg=r.stderr)
        data = json.loads(r.stdout)
        self.assertEqual(data["error"], "CONFLICT")

    def test_worktree_add_own_agent_passes(self):
        r0 = self._reserve("C:/busy-wt", "feat/foo")
        r = _run_cli(
            [
                "check-command",
                "--command",
                "git worktree add C:/busy-wt feat/foo",
                "--agent-id",
                r0.agent_id,
            ],
            store_path=self.store_path,
        )
        self.assertEqual(r.returncode, 0, msg=r.stderr)


# ---------------------------------------------------------------------------
# Multi-process mutual exclusion test
# ---------------------------------------------------------------------------
def _child_reserve(args):
    """Worker invoked via multiprocessing.Pool. Reserves and returns outcome.

    `args`: (store_path, worktree_path, branch, agent_name, barrier_sentinel_path).

    Each worker spins on a sentinel file to synchronize start, then attempts
    to reserve. Returns a dict with success/failure info.
    """
    store_path, worktree_path, branch, agent_name, sentinel = args
    # Tight spin waiting for the sentinel file. Timeout 10s.
    deadline = time.time() + 10
    while not os.path.exists(sentinel):
        if time.time() > deadline:
            return {
                "agent": agent_name,
                "ok": False,
                "error": "sentinel_timeout",
            }
        time.sleep(0.01)
    # Barrier released -> try to reserve.
    store = WorktreeReservationStore(store_path=store_path)
    try:
        r = store.reserve(
            worktree_path=worktree_path,
            branch=branch,
            agent_name=agent_name,
            base_sha="xdeadbeef",
            ttl_seconds=600,
        )
        return {
            "agent": agent_name,
            "ok": True,
            "reservation_id": r.reservation_id,
        }
    except ReservationConflict as e:
        return {
            "agent": agent_name,
            "ok": False,
            "error": "CONFLICT",
            "detail": str(e)[:200],
        }
    except Exception as e:  # pragma: no cover - defensive
        return {
            "agent": agent_name,
            "ok": False,
            "error": type(e).__name__,
            "detail": str(e)[:200],
        }


class MultiProcessMutualExclusionTests(unittest.TestCase):
    """Real multi-process test: N procesos compiten por el mismo
    (worktree_path, branch). Solo UNO debe ganar.

    Esto va mas alla del test T5 existente (que usa threading dentro de un
    proceso). filelock garantiza exclusion mutua inter-proceso real, no
    solo intra-proceso."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.store_path = str(Path(self._tmp.name) / "res.json")
        self.sentinel = str(Path(self._tmp.name) / "GO")

    def tearDown(self):
        self._tmp.cleanup()

    def test_ten_processes_exactly_one_wins(self):
        """10 workers via multiprocessing.Pool. Exactamente 1 gana la
        reservation, los otros 9 obtienen CONFLICT."""
        n_workers = 10
        args_list = [
            (
                self.store_path,
                "C:/mp-test-wt",
                "feat/race",
                f"agent-{i}",
                self.sentinel,
            )
            for i in range(n_workers)
        ]
        # Start workers first, then release the barrier so they all race.
        # Use spawn context for Windows compatibility (fork not available).
        ctx = mp.get_context("spawn")
        with ctx.Pool(processes=n_workers) as pool:
            async_results = pool.map_async(_child_reserve, args_list)
            # Give workers a moment to reach the barrier.
            time.sleep(0.5)
            # Release the barrier.
            Path(self.sentinel).touch()
            results = async_results.get(timeout=30)

        winners = [r for r in results if r["ok"]]
        losers = [r for r in results if not r["ok"]]
        self.assertEqual(
            len(winners),
            1,
            f"Expected exactly 1 winner, got {len(winners)}. "
            f"Results: {results}",
        )
        self.assertEqual(len(losers), n_workers - 1)
        for loser in losers:
            self.assertEqual(
                loser["error"],
                "CONFLICT",
                f"Loser {loser['agent']} got unexpected error: {loser}",
            )

    def test_different_branches_all_succeed(self):
        """N workers reservando la MISMA path pero DISTINTAS branches ->
        todos exitosos (locks por (path, branch))."""
        n_workers = 5
        args_list = [
            (
                self.store_path,
                "C:/mp-test-wt",
                f"feat/branch-{i}",
                f"agent-{i}",
                self.sentinel,
            )
            for i in range(n_workers)
        ]
        ctx = mp.get_context("spawn")
        with ctx.Pool(processes=n_workers) as pool:
            async_results = pool.map_async(_child_reserve, args_list)
            time.sleep(0.5)
            Path(self.sentinel).touch()
            results = async_results.get(timeout=30)

        winners = [r for r in results if r["ok"]]
        self.assertEqual(
            len(winners),
            n_workers,
            f"Expected all {n_workers} winners, got {len(winners)}. "
            f"Results: {results}",
        )

    def test_subprocess_cli_mutual_exclusion(self):
        """Testea exclusion real via el BINARIO del CLI (no via API Python
        directa) para validar la ruta que efectivamente usan los hooks.

        N procesos invocan `wt_lock.py reserve` concurrentemente sobre el
        mismo (path, branch). Solo UNO debe terminar con exit 0; el resto
        debe terminar con exit 2 (CONFLICT).
        """
        n_workers = 5
        processes = []
        for i in range(n_workers):
            cmd = [
                sys.executable,
                CLI_PATH,
                "--store",
                self.store_path,
                "reserve",
                "--worktree",
                "C:/cli-race-wt",
                "--branch",
                "feat/cli-race",
                "--agent",
                f"cli-agent-{i}",
                "--base-sha",
                "feedface",
                "--ttl",
                "300",
            ]
            processes.append(
                subprocess.Popen(
                    cmd,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                )
            )
        results = []
        for p in processes:
            try:
                stdout, stderr = p.communicate(timeout=30)
            except subprocess.TimeoutExpired:
                p.kill()
                stdout, stderr = p.communicate()
            results.append((p.returncode, stdout, stderr))

        exit_codes = [rc for rc, _, _ in results]
        winners = [rc for rc in exit_codes if rc == 0]
        losers = [rc for rc in exit_codes if rc == 2]
        others = [rc for rc in exit_codes if rc not in (0, 2)]
        self.assertEqual(
            len(winners),
            1,
            f"Expected 1 winner (exit 0), got {len(winners)}. "
            f"Exit codes: {exit_codes}. Stderr of first: {results[0][2][:500]}",
        )
        self.assertEqual(
            len(losers),
            n_workers - 1,
            f"Expected {n_workers - 1} losers (exit 2), got {len(losers)}. "
            f"Exit codes: {exit_codes}",
        )
        self.assertEqual(
            others,
            [],
            f"No worker should exit with an unexpected code. Got: {others}",
        )


# ---------------------------------------------------------------------------
# Integration flow test
# ---------------------------------------------------------------------------
class EndToEndFlowTests(unittest.TestCase):
    """Simulate the full hook-orchestrator-agent flow end-to-end via CLI."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.store_path = Path(self._tmp.name) / "res.json"

    def tearDown(self):
        self._tmp.cleanup()

    def test_reserve_then_check_command_shows_conflict(self):
        # Step 1: Agent A reserves a worktree.
        r1 = _run_cli(
            [
                "reserve",
                "--worktree",
                "C:/e2e-wt",
                "--branch",
                "feat/e2e",
                "--agent",
                "agent-a",
                "--base-sha",
                "cafeb0b",
                "--ttl",
                "600",
            ],
            store_path=self.store_path,
        )
        self.assertEqual(r1.returncode, 0, msg=r1.stderr)
        data1 = json.loads(r1.stdout)
        agent_a_id = data1["reservation"]["agent_id"]
        reservation_id = data1["reservation"]["reservation_id"]

        # Step 2: Agent B attempts git worktree add -> blocked.
        r2 = _run_cli(
            [
                "check-command",
                "--command",
                "git worktree add C:/e2e-wt feat/e2e",
                "--agent-id",
                "agent-b-different-uuid",
            ],
            store_path=self.store_path,
        )
        self.assertEqual(r2.returncode, 2, msg=r2.stderr)

        # Step 3: Agent A re-check: no conflict (own-agent allowance).
        r3 = _run_cli(
            [
                "check-command",
                "--command",
                "git worktree add C:/e2e-wt feat/e2e",
                "--agent-id",
                agent_a_id,
            ],
            store_path=self.store_path,
        )
        self.assertEqual(r3.returncode, 0, msg=r3.stderr)

        # Step 4: Agent A releases.
        r4 = _run_cli(
            ["release", "--id", reservation_id],
            store_path=self.store_path,
        )
        self.assertEqual(r4.returncode, 0, msg=r4.stderr)

        # Step 5: Agent B retries, now free.
        r5 = _run_cli(
            [
                "check-command",
                "--command",
                "git worktree add C:/e2e-wt feat/e2e",
                "--agent-id",
                "agent-b-different-uuid",
            ],
            store_path=self.store_path,
        )
        self.assertEqual(r5.returncode, 0, msg=r5.stderr)


def _run():
    loader = unittest.TestLoader()
    suite = loader.loadTestsFromModule(sys.modules[__name__])
    runner = unittest.TextTestRunner(verbosity=2)
    result = runner.run(suite)
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(_run())
