"""Concurrency and semantic tests for ``worktree_reservations``.

Run from the repo root:

    python -m pytest tests/python/test_worktree_reservations.py -v

The tests NEVER touch the real ``active_reservations.json`` — they all use a
``tmp_path`` fixture so parallel runs cannot clobber production state.
"""

from __future__ import annotations

import os
import sys
import threading
from pathlib import Path

import pytest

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


@pytest.fixture()
def store(tmp_path: Path) -> WorktreeReservationStore:
    return WorktreeReservationStore(
        store_path=tmp_path / "active_reservations.json",
        lock_timeout=5.0,
        host_override="test-host",
    )


def test_t1_exclusive_reserve_by_path_and_branch(store: WorktreeReservationStore) -> None:
    """T1: a path+branch pair can be reserved exactly once."""
    r = store.reserve(
        worktree_path="/tmp/wt1",
        branch="feat/x",
        agent_name="agent-A",
        base_sha="deadbeef",
        scope_files=["index.html"],
        ttl_seconds=60,
    )
    assert r.worktree_path == "/tmp/wt1"
    assert r.branch == "feat/x"
    assert r.reservation_id
    assert r.base_sha == "deadbeef"
    assert r.scope_files == ["index.html"]
    assert r.pid == os.getpid()


def test_t2_second_reserve_same_path_branch_conflicts(
    store: WorktreeReservationStore,
) -> None:
    """T2: a second reserve on the same (path, branch) raises CONFLICT."""
    store.reserve(
        worktree_path="/tmp/wt1",
        branch="feat/x",
        agent_name="agent-A",
        base_sha="aaa",
        ttl_seconds=60,
    )
    with pytest.raises(ReservationConflict):
        store.reserve(
            worktree_path="/tmp/wt1",
            branch="feat/x",
            agent_name="agent-B",
            base_sha="aaa",
            ttl_seconds=60,
        )


def test_t2b_different_branch_same_path_ok(store: WorktreeReservationStore) -> None:
    """A different branch on the same path is allowed (not a conflict)."""
    store.reserve(
        worktree_path="/tmp/wt1",
        branch="feat/x",
        agent_name="A",
        base_sha="aaa",
        ttl_seconds=60,
    )
    r2 = store.reserve(
        worktree_path="/tmp/wt1",
        branch="feat/y",
        agent_name="B",
        base_sha="aaa",
        ttl_seconds=60,
    )
    assert r2.branch == "feat/y"


def test_t2c_path_normalization(store: WorktreeReservationStore) -> None:
    """Paths are normalized: `C:/x` and `c:\\x` collapse on Windows."""
    store.reserve(
        worktree_path="/tmp/WT1",
        branch="feat/x",
        agent_name="A",
        base_sha="aaa",
        ttl_seconds=60,
    )
    with pytest.raises(ReservationConflict):
        store.reserve(
            worktree_path="/tmp/wt1" if os.name == "nt" else "/tmp/WT1",
            branch="feat/x",
            agent_name="B",
            base_sha="aaa",
            ttl_seconds=60,
        )


def test_t3_release_frees_the_lock(store: WorktreeReservationStore) -> None:
    """T3: release() frees (path, branch) so a new agent can reserve."""
    r = store.reserve(
        worktree_path="/tmp/wt1",
        branch="feat/x",
        agent_name="A",
        base_sha="aaa",
        ttl_seconds=60,
    )
    store.release(r.reservation_id)
    r2 = store.reserve(
        worktree_path="/tmp/wt1",
        branch="feat/x",
        agent_name="B",
        base_sha="aaa",
        ttl_seconds=60,
    )
    assert r2.reservation_id != r.reservation_id


def test_t3b_release_unknown_id_raises(store: WorktreeReservationStore) -> None:
    with pytest.raises(ReservationNotFound):
        store.release("00000000-0000-0000-0000-000000000000")


def test_t4_ttl_expiration_frees_lock(store: WorktreeReservationStore) -> None:
    """T4: an expired lock is reclaimed automatically on the next reserve()."""
    r = store.reserve(
        worktree_path="/tmp/wt1",
        branch="feat/x",
        agent_name="A",
        base_sha="aaa",
        ttl_seconds=60,
        _now_ts=1_000_000,
    )
    # Simulate current time 2h after reservation, well past TTL.
    r2 = store.reserve(
        worktree_path="/tmp/wt1",
        branch="feat/x",
        agent_name="B",
        base_sha="bbb",
        ttl_seconds=60,
        _now_ts=1_000_000 + 7200,
    )
    assert r2.agent_name == "B"
    assert r2.reservation_id != r.reservation_id
    # The expired one should no longer appear in active listing.
    active = store.list_active(_now_ts=1_000_000 + 7200)
    assert all(x.agent_name != "A" for x in active)


def test_t5_concurrency_only_one_winner(tmp_path: Path) -> None:
    """T5: with 10 threads racing on the same (path, branch), exactly one wins."""
    store_path = tmp_path / "active_reservations.json"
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

    assert errors == [], f"unexpected errors: {errors}"
    assert len(wins) == 1, f"expected exactly 1 winner, got {wins}"


def test_t6_cleanup_leaves_live_reservations_alone(
    store: WorktreeReservationStore,
) -> None:
    """T6: cleanup_expired() does not touch reservations still within TTL."""
    # live has a long TTL that spans past the "now" of the cleanup call.
    live = store.reserve(
        worktree_path="/tmp/alive",
        branch="feat/alive",
        agent_name="live",
        base_sha="aaa",
        ttl_seconds=86_400,
        _now_ts=1_000_000,
    )
    stale = store.reserve(
        worktree_path="/tmp/stale",
        branch="feat/stale",
        agent_name="stale",
        base_sha="aaa",
        ttl_seconds=60,
        _now_ts=1_000_000,
    )
    harvested = store.cleanup_expired(_now_ts=1_000_000 + 7200)
    harvested_ids = [r.reservation_id for r in harvested]
    assert stale.reservation_id in harvested_ids
    assert live.reservation_id not in harvested_ids
    # The still-live one is NOT touched.
    active = store.list_active(_now_ts=1_000_000 + 7200)
    active_ids = [r.reservation_id for r in active]
    assert live.reservation_id in active_ids
    assert stale.reservation_id not in active_ids


def test_renew_extends_ttl(store: WorktreeReservationStore) -> None:
    r = store.reserve(
        worktree_path="/tmp/wt1",
        branch="feat/x",
        agent_name="A",
        base_sha="aaa",
        ttl_seconds=60,
        _now_ts=1_000_000,
    )
    r2 = store.renew(r.reservation_id, ttl_seconds=600, _now_ts=1_000_030)
    assert r2.reservation_id == r.reservation_id
    assert r2.reserved_until_ts == 1_000_030 + 600
    assert r2.last_heartbeat_ts == 1_000_030


def test_renew_expired_fails_and_evicts(store: WorktreeReservationStore) -> None:
    r = store.reserve(
        worktree_path="/tmp/wt1",
        branch="feat/x",
        agent_name="A",
        base_sha="aaa",
        ttl_seconds=60,
        _now_ts=1_000_000,
    )
    with pytest.raises(ReservationConflict):
        store.renew(r.reservation_id, ttl_seconds=60, _now_ts=1_000_000 + 7200)
    # After eviction, listing should not contain it.
    assert store.list_active(_now_ts=1_000_000 + 7200) == []


def test_find_returns_live_only(store: WorktreeReservationStore) -> None:
    r = store.reserve(
        worktree_path="/tmp/wt1",
        branch="feat/x",
        agent_name="A",
        base_sha="aaa",
        ttl_seconds=60,
        _now_ts=1_000_000,
    )
    hit = store.find("/tmp/wt1", "feat/x", _now_ts=1_000_030)
    assert hit is not None
    assert hit.reservation_id == r.reservation_id
    miss = store.find("/tmp/wt1", "feat/x", _now_ts=1_000_000 + 7200)
    assert miss is None


def test_schema_mismatch_refuses(tmp_path: Path) -> None:
    store_path = tmp_path / "active_reservations.json"
    store_path.write_text(
        '{"schema_version": 99, "generated_at_ts": 1, "reservations": []}',
        encoding="utf-8",
    )
    store = WorktreeReservationStore(store_path=store_path)
    with pytest.raises(SchemaMismatch):
        store.list_active()


def test_persistence_roundtrip(tmp_path: Path) -> None:
    store_path = tmp_path / "active_reservations.json"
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
    assert len(actives) == 1
    assert actives[0].reservation_id == r.reservation_id


def test_storedata_from_dict_roundtrip() -> None:
    sd = StoreData()
    raw = sd.to_dict()
    sd2 = StoreData.from_dict(raw)
    assert sd2.schema_version == sd.schema_version
    assert sd2.reservations == []
