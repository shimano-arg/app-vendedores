"""Cooperative worktree reservation mechanism.

This module provides a cross-platform cooperative lock for git worktrees used
by multi-agent workflows. The goal is NOT to force git (git has its own
``worktree lock`` concept and this mechanism is COMPATIBLE with it), but to
let orchestrators and subagents coordinate who writes where without stepping
on each other.

Design choices
--------------
* **Persistent store**: single JSON file (``active_reservations.json``) outside
  the repo (lives in ``RESPUESTAS/MODERNIZACION_MASTER/registry/``).
* **Atomicity**: ``filelock.FileLock`` guards every read-modify-write cycle.
  A sibling ``.lock`` file is created next to the JSON; it is NEVER committed
  to the repo.
* **Identity**: each reservation records ``agent_name``, ``agent_id`` (UUID4),
  ``pid`` and ``host`` so interrupted agents can be detected.
* **Scope**: a reservation is keyed by ``(worktree_path, branch)``. Optional
  ``scope_files`` list is stored for human diagnosis but does NOT grant file
  level isolation (the lock stays worktree-wide).
* **TTL + heartbeat**: ``ttl_seconds`` sets the hard expiry. ``renew()`` bumps
  ``last_heartbeat_ts`` and ``reserved_until_ts``. ``cleanup_expired()``
  harvests any reservation whose ``reserved_until_ts`` has passed.
* **Base SHA**: stored so the caller can later verify the worktree still
  points at the commit it was reserved from.

Schema version
--------------
The persisted JSON carries a ``schema_version`` integer. A loader that
encounters a higher version MUST refuse to write and surface an error.
"""

from __future__ import annotations

import json
import os
import socket
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

try:
    from filelock import FileLock, Timeout
except ImportError as exc:  # pragma: no cover - deployment guard
    raise ImportError(
        "filelock is required. Install with: pip install filelock"
    ) from exc


SCHEMA_VERSION = 1
DEFAULT_TTL_SECONDS = 7200  # 2h
DEFAULT_LOCK_TIMEOUT_SECONDS = 10
DEFAULT_STORE_PATH = (
    r"C:\Users\shimano.sandbox\Desktop\RESPUESTAS\MODERNIZACION_MASTER\registry"
    r"\active_reservations.json"
)


class ReservationError(Exception):
    """Base error for reservation operations."""


class ReservationConflict(ReservationError):
    """Raised when a reserve/renew cannot proceed because another agent holds it."""


class ReservationNotFound(ReservationError):
    """Raised when release/renew references an unknown reservation id."""


class SchemaMismatch(ReservationError):
    """Raised when the persisted schema version is newer than this code."""


@dataclass
class Reservation:
    """Single reservation entry persisted in ``active_reservations.json``."""

    reservation_id: str
    worktree_path: str
    branch: str
    base_sha: str
    agent_name: str
    agent_id: str
    pid: int
    host: str
    scope_files: list[str]
    created_at_ts: int
    reserved_until_ts: int
    last_heartbeat_ts: int
    ttl_seconds: int
    notes: str | None = None

    def is_expired(self, now_ts: int | None = None) -> bool:
        now_ts = now_ts if now_ts is not None else int(time.time())
        return now_ts > self.reserved_until_ts

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Reservation:
        return cls(**data)


@dataclass
class StoreData:
    """Shape of the persisted JSON."""

    schema_version: int = SCHEMA_VERSION
    generated_at_ts: int = field(default_factory=lambda: int(time.time()))
    reservations: list[Reservation] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "schema_version": self.schema_version,
            "generated_at_ts": self.generated_at_ts,
            "reservations": [r.to_dict() for r in self.reservations],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> StoreData:
        version = int(data.get("schema_version", SCHEMA_VERSION))
        if version > SCHEMA_VERSION:
            raise SchemaMismatch(
                f"Store schema version {version} is newer than code schema "
                f"{SCHEMA_VERSION}. Refusing to operate."
            )
        reservations = [Reservation.from_dict(r) for r in data.get("reservations", [])]
        return cls(
            schema_version=version,
            generated_at_ts=int(data.get("generated_at_ts", 0)),
            reservations=reservations,
        )


def _normalize_path(path: str | os.PathLike[str]) -> str:
    """Produce a stable string key for a worktree path."""
    p = Path(path)
    try:
        p = p.resolve(strict=False)
    except OSError:
        pass
    # Case-insensitive on Windows so ``C:\x`` and ``c:\x`` collapse.
    s = str(p)
    if os.name == "nt":
        s = s.lower()
    return s.replace("\\", "/")


def _pid_alive(pid: int) -> bool:
    """Best effort check whether ``pid`` still exists on this host."""
    if pid <= 0:
        return False
    if os.name == "nt":
        # Windows: use tasklist; avoid raising if the tool is missing.
        import subprocess

        try:
            out = subprocess.run(
                ["tasklist", "/FI", f"PID eq {pid}", "/NH"],
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
            return str(pid) in out.stdout
        except (FileNotFoundError, subprocess.TimeoutExpired):
            return True  # best effort, fail open
    else:
        try:
            os.kill(pid, 0)
            return True
        except OSError:
            return False


class WorktreeReservationStore:
    """File-backed cooperative lock store.

    Instantiate once per operation; every public method acquires the sibling
    ``.lock`` file via ``filelock.FileLock`` for the duration of the call.
    """

    def __init__(
        self,
        store_path: str | os.PathLike[str] = DEFAULT_STORE_PATH,
        lock_timeout: float = DEFAULT_LOCK_TIMEOUT_SECONDS,
        host_override: str | None = None,
    ) -> None:
        self.store_path = Path(store_path)
        self.lock_path = self.store_path.with_suffix(self.store_path.suffix + ".lock")
        self.lock_timeout = lock_timeout
        self._host = host_override or socket.gethostname()
        self.store_path.parent.mkdir(parents=True, exist_ok=True)

    # ------------------------------------------------------------------
    # IO helpers
    # ------------------------------------------------------------------
    def _load(self) -> StoreData:
        if not self.store_path.exists():
            return StoreData()
        try:
            raw = self.store_path.read_text(encoding="utf-8")
        except OSError as exc:  # pragma: no cover
            raise ReservationError(f"cannot read store: {exc}") from exc
        if not raw.strip():
            return StoreData()
        try:
            data = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise ReservationError(f"corrupt store JSON: {exc}") from exc
        return StoreData.from_dict(data)

    def _save(self, store: StoreData) -> None:
        store.generated_at_ts = int(time.time())
        tmp = self.store_path.with_suffix(self.store_path.suffix + ".tmp")
        tmp.write_text(
            json.dumps(store.to_dict(), indent=2, ensure_ascii=False),
            encoding="utf-8",
        )
        os.replace(tmp, self.store_path)

    def _file_lock(self) -> FileLock:
        return FileLock(str(self.lock_path), timeout=self.lock_timeout)

    # ------------------------------------------------------------------
    # Public API
    # ------------------------------------------------------------------
    def reserve(
        self,
        worktree_path: str,
        branch: str,
        agent_name: str,
        base_sha: str,
        scope_files: list[str] | None = None,
        ttl_seconds: int = DEFAULT_TTL_SECONDS,
        notes: str | None = None,
        agent_id: str | None = None,
        pid: int | None = None,
        _now_ts: int | None = None,
    ) -> Reservation:
        """Acquire an exclusive reservation on ``(worktree_path, branch)``.

        Raises :class:`ReservationConflict` if a live reservation exists.
        """
        if ttl_seconds <= 0:
            raise ValueError("ttl_seconds must be positive")
        now_ts = _now_ts if _now_ts is not None else int(time.time())
        norm_path = _normalize_path(worktree_path)
        try:
            with self._file_lock():
                store = self._load()
                # drop expired first so a stuck lock does not block
                live = [r for r in store.reservations if not r.is_expired(now_ts)]
                store.reservations = live
                for r in store.reservations:
                    if _normalize_path(r.worktree_path) == norm_path and r.branch == branch:
                        raise ReservationConflict(
                            f"worktree {worktree_path} / branch {branch} already "
                            f"reserved by {r.agent_name}:{r.agent_id} "
                            f"(until {r.reserved_until_ts}, pid={r.pid})"
                        )
                reservation = Reservation(
                    reservation_id=str(uuid.uuid4()),
                    worktree_path=worktree_path,
                    branch=branch,
                    base_sha=base_sha,
                    agent_name=agent_name,
                    agent_id=agent_id or str(uuid.uuid4()),
                    pid=pid if pid is not None else os.getpid(),
                    host=self._host,
                    scope_files=list(scope_files or []),
                    created_at_ts=now_ts,
                    reserved_until_ts=now_ts + ttl_seconds,
                    last_heartbeat_ts=now_ts,
                    ttl_seconds=ttl_seconds,
                    notes=notes,
                )
                store.reservations.append(reservation)
                self._save(store)
                return reservation
        except Timeout as exc:
            raise ReservationError(
                f"file lock busy ({self.lock_timeout}s) on {self.lock_path}"
            ) from exc

    def release(self, reservation_id: str) -> None:
        """Release a reservation. No-op friendly: raises if id not found."""
        try:
            with self._file_lock():
                store = self._load()
                before = len(store.reservations)
                store.reservations = [
                    r for r in store.reservations if r.reservation_id != reservation_id
                ]
                if len(store.reservations) == before:
                    raise ReservationNotFound(
                        f"reservation {reservation_id} not found"
                    )
                self._save(store)
        except Timeout as exc:
            raise ReservationError(
                f"file lock busy ({self.lock_timeout}s) on {self.lock_path}"
            ) from exc

    def renew(
        self,
        reservation_id: str,
        ttl_seconds: int = DEFAULT_TTL_SECONDS,
        _now_ts: int | None = None,
    ) -> Reservation:
        """Extend TTL and bump heartbeat. Fails if already expired."""
        if ttl_seconds <= 0:
            raise ValueError("ttl_seconds must be positive")
        now_ts = _now_ts if _now_ts is not None else int(time.time())
        try:
            with self._file_lock():
                store = self._load()
                target: Reservation | None = None
                for r in store.reservations:
                    if r.reservation_id == reservation_id:
                        target = r
                        break
                if target is None:
                    raise ReservationNotFound(
                        f"reservation {reservation_id} not found"
                    )
                if target.is_expired(now_ts):
                    # harvest it to keep store clean and tell the caller
                    store.reservations = [
                        r for r in store.reservations if r.reservation_id != reservation_id
                    ]
                    self._save(store)
                    raise ReservationConflict(
                        f"reservation {reservation_id} already expired; must reserve again"
                    )
                target.reserved_until_ts = now_ts + ttl_seconds
                target.last_heartbeat_ts = now_ts
                target.ttl_seconds = ttl_seconds
                self._save(store)
                return target
        except Timeout as exc:
            raise ReservationError(
                f"file lock busy ({self.lock_timeout}s) on {self.lock_path}"
            ) from exc

    def list_active(
        self, _now_ts: int | None = None, include_expired: bool = False
    ) -> list[Reservation]:
        now_ts = _now_ts if _now_ts is not None else int(time.time())
        try:
            with self._file_lock():
                store = self._load()
                if include_expired:
                    return list(store.reservations)
                return [r for r in store.reservations if not r.is_expired(now_ts)]
        except Timeout as exc:
            raise ReservationError(
                f"file lock busy ({self.lock_timeout}s) on {self.lock_path}"
            ) from exc

    def cleanup_expired(
        self,
        _now_ts: int | None = None,
        check_pid_liveness: bool = False,
    ) -> list[Reservation]:
        """Drop expired reservations. Return the harvested list.

        If ``check_pid_liveness`` is true, same-host reservations whose pid is
        no longer alive are ALSO harvested even if still within TTL. This only
        covers the local host (``self._host``); other-host entries never count
        as dead regardless of pid.
        """
        now_ts = _now_ts if _now_ts is not None else int(time.time())
        try:
            with self._file_lock():
                store = self._load()
                harvested: list[Reservation] = []
                keep: list[Reservation] = []
                for r in store.reservations:
                    if r.is_expired(now_ts):
                        harvested.append(r)
                        continue
                    if (
                        check_pid_liveness
                        and r.host == self._host
                        and not _pid_alive(r.pid)
                    ):
                        harvested.append(r)
                        continue
                    keep.append(r)
                if harvested:
                    store.reservations = keep
                    self._save(store)
                return harvested
        except Timeout as exc:
            raise ReservationError(
                f"file lock busy ({self.lock_timeout}s) on {self.lock_path}"
            ) from exc

    def find(
        self, worktree_path: str, branch: str, _now_ts: int | None = None
    ) -> Reservation | None:
        """Return the live reservation for ``(path, branch)`` or None."""
        now_ts = _now_ts if _now_ts is not None else int(time.time())
        norm_path = _normalize_path(worktree_path)
        try:
            with self._file_lock():
                store = self._load()
                for r in store.reservations:
                    if r.is_expired(now_ts):
                        continue
                    if (
                        _normalize_path(r.worktree_path) == norm_path
                        and r.branch == branch
                    ):
                        return r
                return None
        except Timeout as exc:
            raise ReservationError(
                f"file lock busy ({self.lock_timeout}s) on {self.lock_path}"
            ) from exc


__all__ = [
    "SCHEMA_VERSION",
    "DEFAULT_TTL_SECONDS",
    "DEFAULT_STORE_PATH",
    "Reservation",
    "ReservationError",
    "ReservationConflict",
    "ReservationNotFound",
    "SchemaMismatch",
    "StoreData",
    "WorktreeReservationStore",
]
