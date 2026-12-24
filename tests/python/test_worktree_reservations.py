"""Concurrency and semantic tests for ``worktree_reservations``.

Run from the repo root with stdlib unittest (no external deps):

    python3 tests/python/test_worktree_reservations.py

Convencion Python del repo (C9-D4 2026-11-03): tests Python usan solo stdlib,
sin red ni credenciales; el workflow ``test-and-lint.yml`` los ejecuta con
``python3 "$f"`` directo. Por eso NO se usa pytest.

Los tests NUNCA tocan el ``active_reservations.json`` real: todos crean un
``tempfile.TemporaryDirectory`` propio en setUp para que corridas paralelas
no se pisen con estado de produccion.
"""

from __future__ import annotations

import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts" / "governance"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

from worktree_reservations import (  # noqa: E402
    ReservationConflict,
    ReservationNotFound,
    SchemaMismatch,
    StoreData,
    WorktreeReservationStore,
)


class TestWorktreeReservations(unittest.TestCase):
    """15 tests de WorktreeReservationStore (semanticas + T5 concurrencia).

    Reemplaza el fixture pytest ``store`` por ``setUp()``: cada test arranca
    con un directorio temporal propio y un ``WorktreeReservationStore``
    nuevo apuntando a ``<tmp>/active_reservations.json``.
    """

    def setUp(self) -> None:
        # Equivalente al fixture pytest `tmp_path`: un tempdir por test que
        # se limpia en tearDown. Garantiza aislamiento total entre tests.
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self._tmp.name)
        # Equivalente al fixture pytest `store`: WorktreeReservationStore
        # con host_override fijo para que el test sea deterministico.
        self.store = WorktreeReservationStore(
            store_path=self.tmp_path / "active_reservations.json",
            lock_timeout=5.0,
            host_override="test-host",
        )

    def tearDown(self) -> None:
        # Libera el tempdir (TemporaryDirectory.cleanup en Windows a veces
        # falla si un handle quedo abierto; ignorar porque son unit tests).
        try:
            self._tmp.cleanup()
        except Exception:
            pass

    def test_t1_exclusive_reserve_by_path_and_branch(self) -> None:
        """T1: a path+branch pair can be reserved exactly once."""
        r = self.store.reserve(
            worktree_path="/tmp/wt1",
            branch="feat/x",
            agent_name="agent-A",
            base_sha="deadbeef",
            scope_files=["index.html"],
            ttl_seconds=60,
        )
        self.assertEqual(r.worktree_path, "/tmp/wt1")
        self.assertEqual(r.branch, "feat/x")
        self.assertTrue(r.reservation_id)
        self.assertEqual(r.base_sha, "deadbeef")
        self.assertEqual(r.scope_files, ["index.html"])
        self.assertEqual(r.pid, os.getpid())

    def test_t2_second_reserve_same_path_branch_conflicts(self) -> None:
        """T2: a second reserve on the same (path, branch) raises CONFLICT."""
        self.store.reserve(
            worktree_path="/tmp/wt1",
            branch="feat/x",
            agent_name="agent-A",
            base_sha="aaa",
            ttl_seconds=60,
        )
        with self.assertRaises(ReservationConflict):
            self.store.reserve(
                worktree_path="/tmp/wt1",
                branch="feat/x",
                agent_name="agent-B",
                base_sha="aaa",
                ttl_seconds=60,
            )

    def test_t2b_different_branch_same_path_ok(self) -> None:
        """A different branch on the same path is allowed (not a conflict)."""
        self.store.reserve(
            worktree_path="/tmp/wt1",
            branch="feat/x",
            agent_name="A",
            base_sha="aaa",
            ttl_seconds=60,
        )
        r2 = self.store.reserve(
            worktree_path="/tmp/wt1",
            branch="feat/y",
            agent_name="B",
            base_sha="aaa",
            ttl_seconds=60,
        )
        self.assertEqual(r2.branch, "feat/y")

    def test_t2c_path_normalization(self) -> None:
        """Paths are normalized: `C:/x` and `c:\\x` collapse on Windows."""
        self.store.reserve(
            worktree_path="/tmp/WT1",
            branch="feat/x",
            agent_name="A",
            base_sha="aaa",
            ttl_seconds=60,
        )
        with self.assertRaises(ReservationConflict):
            self.store.reserve(
                worktree_path="/tmp/wt1" if os.name == "nt" else "/tmp/WT1",
                branch="feat/x",
                agent_name="B",
                base_sha="aaa",
                ttl_seconds=60,
            )

    def test_t3_release_frees_the_lock(self) -> None:
        """T3: release() frees (path, branch) so a new agent can reserve."""
        r = self.store.reserve(
            worktree_path="/tmp/wt1",
            branch="feat/x",
            agent_name="A",
            base_sha="aaa",
            ttl_seconds=60,
        )
        self.store.release(r.reservation_id)
        r2 = self.store.reserve(
            worktree_path="/tmp/wt1",
            branch="feat/x",
            agent_name="B",
            base_sha="aaa",
            ttl_seconds=60,
        )
        self.assertNotEqual(r2.reservation_id, r.reservation_id)

    def test_t3b_release_unknown_id_raises(self) -> None:
        with self.assertRaises(ReservationNotFound):
            self.store.release("00000000-0000-0000-0000-000000000000")

    def test_t4_ttl_expiration_frees_lock(self) -> None:
        """T4: an expired lock is reclaimed automatically on the next reserve()."""
        r = self.store.reserve(
            worktree_path="/tmp/wt1",
            branch="feat/x",
            agent_name="A",
            base_sha="aaa",
            ttl_seconds=60,
            _now_ts=1_000_000,
        )
        # Simulate current time 2h after reservation, well past TTL.
        r2 = self.store.reserve(
            worktree_path="/tmp/wt1",
            branch="feat/x",
            agent_name="B",
            base_sha="bbb",
            ttl_seconds=60,
            _now_ts=1_000_000 + 7200,
        )
        self.assertEqual(r2.agent_name, "B")
        self.assertNotEqual(r2.reservation_id, r.reservation_id)
        # The expired one should no longer appear in active listing.
        active = self.store.list_active(_now_ts=1_000_000 + 7200)
        self.assertTrue(all(x.agent_name != "A" for x in active))

    def test_t5_concurrency_only_one_winner(self) -> None:
        """T5: with 10 threads racing on the same (path, branch), exactly one wins.

        Equivalente al test pytest con `tmp_path` directo: NO usa el store
        del setUp porque cada thread necesita su propia instancia de
        ``WorktreeReservationStore`` apuntando al mismo archivo JSON,
        para probar el locking a nivel de archivo (no in-process).
        """
        store_path = self.tmp_path / "active_reservations.json"
        wins: list[str] = []
        errors: list[Exception] = []

        def worker(ix: int) -> None:
            s = WorktreeReservationStore(
                store_path=store_path, lock_timeout=10.0, host_override="test-host"
            )
            try:
                r = s.reserve(
                    worktree_path="/tmp/race",
                    branch="feat/race",
                    agent_name=f"agent-{ix}",
                    base_sha="aaa",
                    ttl_seconds=600,
                )
                wins.append(r.agent_name)
            except ReservationConflict:
                pass
            except Exception as e:  # pragma: no cover
                errors.append(e)

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(10)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=30)

        self.assertEqual(errors, [], f"unexpected errors: {errors}")
        self.assertEqual(len(wins), 1, f"expected exactly 1 winner, got {wins}")

    def test_t6_cleanup_leaves_live_reservations_alone(self) -> None:
        """T6: cleanup_expired() does not touch reservations still within TTL."""
        # live has a long TTL that spans past the "now" of the cleanup call.
        live = self.store.reserve(
            worktree_path="/tmp/alive",
            branch="feat/alive",
            agent_name="live",
            base_sha="aaa",
            ttl_seconds=86_400,
            _now_ts=1_000_000,
        )
        stale = self.store.reserve(
            worktree_path="/tmp/stale",
            branch="feat/stale",
            agent_name="stale",
            base_sha="aaa",
            ttl_seconds=60,
            _now_ts=1_000_000,
        )
        harvested = self.store.cleanup_expired(_now_ts=1_000_000 + 7200)
        harvested_ids = [r.reservation_id for r in harvested]
        self.assertIn(stale.reservation_id, harvested_ids)
        self.assertNotIn(live.reservation_id, harvested_ids)
        # The still-live one is NOT touched.
        active = self.store.list_active(_now_ts=1_000_000 + 7200)
        active_ids = [r.reservation_id for r in active]
        self.assertIn(live.reservation_id, active_ids)
        self.assertNotIn(stale.reservation_id, active_ids)

    def test_renew_extends_ttl(self) -> None:
        r = self.store.reserve(
            worktree_path="/tmp/wt1",
            branch="feat/x",
            agent_name="A",
            base_sha="aaa",
            ttl_seconds=60,
            _now_ts=1_000_000,
        )
        r2 = self.store.renew(r.reservation_id, ttl_seconds=600, _now_ts=1_000_030)
        self.assertEqual(r2.reservation_id, r.reservation_id)
        self.assertEqual(r2.reserved_until_ts, 1_000_030 + 600)
        self.assertEqual(r2.last_heartbeat_ts, 1_000_030)

    def test_renew_expired_fails_and_evicts(self) -> None:
        r = self.store.reserve(
            worktree_path="/tmp/wt1",
            branch="feat/x",
            agent_name="A",
            base_sha="aaa",
            ttl_seconds=60,
            _now_ts=1_000_000,
        )
        with self.assertRaises(ReservationConflict):
            self.store.renew(r.reservation_id, ttl_seconds=60, _now_ts=1_000_000 + 7200)
        # After eviction, listing should not contain it.
        self.assertEqual(self.store.list_active(_now_ts=1_000_000 + 7200), [])

    def test_find_returns_live_only(self) -> None:
        r = self.store.reserve(
            worktree_path="/tmp/wt1",
            branch="feat/x",
            agent_name="A",
            base_sha="aaa",
            ttl_seconds=60,
            _now_ts=1_000_000,
        )
        hit = self.store.find("/tmp/wt1", "feat/x", _now_ts=1_000_030)
        self.assertIsNotNone(hit)
        self.assertEqual(hit.reservation_id, r.reservation_id)
        miss = self.store.find("/tmp/wt1", "feat/x", _now_ts=1_000_000 + 7200)
        self.assertIsNone(miss)

    def test_schema_mismatch_refuses(self) -> None:
        store_path = self.tmp_path / "active_reservations.json"
        store_path.write_text(
            '{"schema_version": 99, "generated_at_ts": 1, "reservations": []}',
            encoding="utf-8",
        )
        store = WorktreeReservationStore(store_path=store_path)
        with self.assertRaises(SchemaMismatch):
            store.list_active()

    def test_persistence_roundtrip(self) -> None:
        store_path = self.tmp_path / "active_reservations.json"
        s1 = WorktreeReservationStore(store_path=store_path, host_override="h1")
        r = s1.reserve(
            worktree_path="/tmp/wt1",
            branch="feat/x",
            agent_name="A",
            base_sha="aaa",
            ttl_seconds=600,
        )
        # New store instance on same file should see the reservation
        s2 = WorktreeReservationStore(store_path=store_path, host_override="h2")
        actives = s2.list_active()
        self.assertEqual(len(actives), 1)
        self.assertEqual(actives[0].reservation_id, r.reservation_id)

    def test_storedata_from_dict_roundtrip(self) -> None:
        sd = StoreData()
        raw = sd.to_dict()
        sd2 = StoreData.from_dict(raw)
        self.assertEqual(sd2.schema_version, sd.schema_version)
        self.assertEqual(sd2.reservations, [])


if __name__ == "__main__":
    unittest.main()
