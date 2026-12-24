"""
Tests A07 idempotencia persistente (R8 §12 - 2026-11-30)
=========================================================

Cubre el modulo `milestone_idempotency`:
  - compute_cache_key: determinismo y formato valido.
  - check_marker: casos no-existe / existe-fresh / existe-expirado / corrupto.
  - write_marker: write atomico + roundtrip con check_marker.
  - CLI check: exit code 0/42 correctos.
  - CLI write: crea archivo.
  - CLI compute-key: output stable.

Compatible con el runner CI (python3 tests/python/test_*.py). Stdlib only.
"""
from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path


# ---------------------------------------------------------------------------
# Carga del modulo bajo test.
# ---------------------------------------------------------------------------
_HERE = os.path.dirname(os.path.abspath(__file__))
_REPO_ROOT = os.path.abspath(os.path.join(_HERE, "..", ".."))
_SCRIPT_PATH = os.path.join(
    _REPO_ROOT, "scripts", "governance", "milestone_idempotency.py"
)
_SMR_PATH = os.path.join(
    _REPO_ROOT, "scripts", "governance", "send_milestone_report.py"
)


def _load_module(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


# Aseguramos que send_milestone_report sea importable como "send_milestone_report"
# cuando milestone_idempotency lo importa lazy.
_gov_dir = os.path.join(_REPO_ROOT, "scripts", "governance")
if _gov_dir not in sys.path:
    sys.path.insert(0, _gov_dir)
_smr = _load_module(_SMR_PATH, "send_milestone_report")
sys.modules["send_milestone_report"] = _smr

mi = _load_module(_SCRIPT_PATH, "milestone_idempotency")


# ---------------------------------------------------------------------------
# Tests.
# ---------------------------------------------------------------------------
class ComputeCacheKeyTests(unittest.TestCase):
    """compute_cache_key: determinismo, formato seguro, rotacion por bucket."""

    def test_deterministic_same_inputs(self):
        now = datetime(2026, 11, 30, 12, 0, 0, tzinfo=timezone.utc)
        k1 = mi.compute_cache_key("H1-F0", "r1", "resumen x", now=now)
        k2 = mi.compute_cache_key("H1-F0", "r1", "resumen x", now=now)
        self.assertEqual(k1, k2)

    def test_different_resumen_different_key(self):
        now = datetime(2026, 11, 30, 12, 0, 0, tzinfo=timezone.utc)
        k1 = mi.compute_cache_key("H1-F0", "r1", "resumen A", now=now)
        k2 = mi.compute_cache_key("H1-F0", "r1", "resumen B", now=now)
        self.assertNotEqual(k1, k2)

    def test_different_revision_different_key(self):
        now = datetime(2026, 11, 30, 12, 0, 0, tzinfo=timezone.utc)
        k1 = mi.compute_cache_key("H1-F0", "r1", "resumen", now=now)
        k2 = mi.compute_cache_key("H1-F0", "r2", "resumen", now=now)
        self.assertNotEqual(k1, k2)

    def test_key_format_safe_for_actions_cache(self):
        """Cache keys deben ser [A-Za-z0-9._/-]."""
        now = datetime(2026, 11, 30, 12, 0, 0, tzinfo=timezone.utc)
        key = mi.compute_cache_key("H1-F0", "r1", "resumen x", now=now)
        # Verifica que todos los chars son safe
        safe_chars = set(
            "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._/-"
        )
        for ch in key:
            self.assertIn(ch, safe_chars, f"char inseguro en key: {ch!r}")

    def test_key_starts_with_milestone_prefix(self):
        now = datetime(2026, 11, 30, 12, 0, 0, tzinfo=timezone.utc)
        key = mi.compute_cache_key("H1-F0", "r1", "resumen x", now=now)
        self.assertTrue(key.startswith("milestone-"))

    def test_date_bucket_rotation_daily(self):
        """Dos keys en dias distintos UTC con mismos inputs deben diferir."""
        day1 = datetime(2026, 11, 30, 23, 59, 0, tzinfo=timezone.utc)
        day2 = datetime(2026, 12, 1, 0, 1, 0, tzinfo=timezone.utc)
        k1 = mi.compute_cache_key("H1", "r1", "x", now=day1)
        k2 = mi.compute_cache_key("H1", "r1", "x", now=day2)
        self.assertNotEqual(k1, k2)

    def test_date_bucket_same_day(self):
        """Mismo dia UTC con mismos inputs = misma key."""
        h1 = datetime(2026, 11, 30, 0, 0, 0, tzinfo=timezone.utc)
        h23 = datetime(2026, 11, 30, 23, 59, 59, tzinfo=timezone.utc)
        k1 = mi.compute_cache_key("H1", "r1", "x", now=h1)
        k2 = mi.compute_cache_key("H1", "r1", "x", now=h23)
        self.assertEqual(k1, k2)

    def test_hourly_bucket_rotation(self):
        """date_bucket_hours=1 debe rotar cada hora."""
        h0 = datetime(2026, 11, 30, 12, 0, 0, tzinfo=timezone.utc)
        h1 = datetime(2026, 11, 30, 13, 0, 0, tzinfo=timezone.utc)
        k0 = mi.compute_cache_key("H1", "r1", "x", date_bucket_hours=1, now=h0)
        k1 = mi.compute_cache_key("H1", "r1", "x", date_bucket_hours=1, now=h1)
        self.assertNotEqual(k0, k1)

    def test_invalid_bucket_hours_raises(self):
        with self.assertRaises(ValueError):
            mi.compute_cache_key("H1", "r1", "x", date_bucket_hours=0)
        with self.assertRaises(ValueError):
            mi.compute_cache_key("H1", "r1", "x", date_bucket_hours=-1)


class CheckMarkerTests(unittest.TestCase):
    """check_marker: no_marker / fresh / expired / corrupt."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.marker = Path(self._tmp.name) / "marker.json"

    def tearDown(self):
        self._tmp.cleanup()

    def test_no_marker(self):
        skip, reason = mi.check_marker(self.marker)
        self.assertFalse(skip)
        self.assertEqual(reason, "no_marker")

    def test_fresh_marker(self):
        now = datetime(2026, 11, 30, 12, 0, 0, tzinfo=timezone.utc)
        self.marker.write_text(
            json.dumps({"sent_at_iso": now.strftime("%Y-%m-%dT%H:%M:%SZ")})
        )
        # Check 1h later: dentro de TTL 24h.
        skip, reason = mi.check_marker(
            self.marker, ttl_hours=24, now=now + timedelta(hours=1)
        )
        self.assertTrue(skip)
        self.assertIn("marker_hit", reason)

    def test_expired_marker(self):
        """Marker de hace 48h con TTL 24h -> expirado."""
        now = datetime(2026, 11, 30, 12, 0, 0, tzinfo=timezone.utc)
        self.marker.write_text(
            json.dumps({"sent_at_iso": now.strftime("%Y-%m-%dT%H:%M:%SZ")})
        )
        skip, reason = mi.check_marker(
            self.marker, ttl_hours=24, now=now + timedelta(hours=48)
        )
        self.assertFalse(skip)
        self.assertEqual(reason, "marker_expired")

    def test_corrupt_marker(self):
        self.marker.write_text("{not valid json")
        skip, reason = mi.check_marker(self.marker)
        self.assertFalse(skip)
        self.assertTrue(reason.startswith("marker_corrupt"))

    def test_marker_without_sent_at(self):
        self.marker.write_text(json.dumps({"foo": "bar"}))
        skip, reason = mi.check_marker(self.marker)
        self.assertFalse(skip)
        self.assertEqual(reason, "marker_no_sent_at")

    def test_marker_bad_iso(self):
        self.marker.write_text(json.dumps({"sent_at_iso": "not-a-date"}))
        skip, reason = mi.check_marker(self.marker)
        self.assertFalse(skip)
        self.assertEqual(reason, "marker_bad_iso")

    def test_marker_naive_datetime_treated_as_utc(self):
        """Marker sin tzinfo se asume UTC (defensivo)."""
        self.marker.write_text(json.dumps({"sent_at_iso": "2026-11-30T12:00:00"}))
        now = datetime(2026, 11, 30, 13, 0, 0, tzinfo=timezone.utc)
        skip, reason = mi.check_marker(self.marker, ttl_hours=24, now=now)
        self.assertTrue(skip)

    def test_ttl_hours_invalid(self):
        self.marker.write_text(
            json.dumps({"sent_at_iso": "2026-11-30T12:00:00Z"})
        )
        with self.assertRaises(ValueError):
            mi.check_marker(self.marker, ttl_hours=0)


class WriteMarkerTests(unittest.TestCase):
    """write_marker: write atomico + roundtrip."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.marker = Path(self._tmp.name) / "sub" / "marker.json"

    def tearDown(self):
        self._tmp.cleanup()

    def test_write_creates_parent_dir(self):
        self.assertFalse(self.marker.parent.exists())
        mi.write_marker(
            self.marker,
            hito_id="H1",
            revision="r1",
            resumen="x",
            recipients_count=1,
        )
        self.assertTrue(self.marker.exists())
        self.assertTrue(self.marker.parent.is_dir())

    def test_write_roundtrip_with_check(self):
        now = datetime(2026, 11, 30, 12, 0, 0, tzinfo=timezone.utc)
        mi.write_marker(
            self.marker,
            hito_id="H1",
            revision="r1",
            resumen="x",
            recipients_count=1,
            sent_at=now,
        )
        skip, reason = mi.check_marker(
            self.marker, ttl_hours=24, now=now + timedelta(minutes=5)
        )
        self.assertTrue(skip)
        self.assertIn("marker_hit", reason)

    def test_write_does_not_contain_resumen(self):
        """El marker NO debe guardar el resumen completo (podria ser sensible)."""
        resumen = "contenido sensible xyz123"
        mi.write_marker(
            self.marker,
            hito_id="H1",
            revision="r1",
            resumen=resumen,
            recipients_count=1,
        )
        data = json.loads(self.marker.read_text(encoding="utf-8"))
        # No debe estar el resumen literal.
        self.assertNotIn("contenido sensible", json.dumps(data))
        # Si debe estar el hash (16 hex chars al menos, o el full SHA).
        self.assertIn("idempotency_hash", data)
        self.assertTrue(len(data["idempotency_hash"]) >= 16)

    def test_write_contains_schema_version(self):
        mi.write_marker(
            self.marker,
            hito_id="H1",
            revision="r1",
            resumen="x",
            recipients_count=0,
        )
        data = json.loads(self.marker.read_text(encoding="utf-8"))
        self.assertEqual(data.get("schema_version"), 1)

    def test_write_preserves_metadata_fields(self):
        mi.write_marker(
            self.marker,
            hito_id="H2",
            revision="r3",
            resumen="x",
            recipients_count=2,
        )
        data = json.loads(self.marker.read_text(encoding="utf-8"))
        self.assertEqual(data["hito_id"], "H2")
        self.assertEqual(data["revision"], "r3")
        self.assertEqual(data["recipients_count"], 2)
        self.assertIn("sent_at_iso", data)


class CliTests(unittest.TestCase):
    """CLI subcommands: compute-key, check, write."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.marker = Path(self._tmp.name) / "marker.json"

    def tearDown(self):
        self._tmp.cleanup()

    def _run_cli(self, args, env=None, check=False):
        """Run milestone_idempotency.py como subprocess. Devuelve CompletedProcess."""
        full_env = dict(os.environ)
        if env:
            full_env.update(env)
        return subprocess.run(
            [sys.executable, _SCRIPT_PATH] + args,
            capture_output=True,
            text=True,
            env=full_env,
            check=check,
        )

    def test_cli_compute_key(self):
        result = self._run_cli(
            [
                "compute-key",
                "--hito-id",
                "H1",
                "--revision",
                "r1",
                "--resumen",
                "resumen cli",
            ]
        )
        self.assertEqual(
            result.returncode, 0, f"stderr={result.stderr!r} stdout={result.stdout!r}"
        )
        # Primera linea del stdout debe ser el key.
        line = result.stdout.strip().splitlines()[0]
        self.assertTrue(line.startswith("milestone-"))

    def test_cli_compute_key_with_env(self):
        """--resumen-env debe leer de env var."""
        result = self._run_cli(
            [
                "compute-key",
                "--hito-id",
                "H1",
                "--revision",
                "r1",
                "--resumen-env",
                "R_VAR",
            ],
            env={"R_VAR": "contenido env"},
        )
        self.assertEqual(result.returncode, 0, msg=result.stderr)
        self.assertTrue(result.stdout.strip().startswith("milestone-"))

    def test_cli_compute_key_missing_resumen_fails(self):
        result = self._run_cli(
            ["compute-key", "--hito-id", "H1", "--revision", "r1"]
        )
        self.assertNotEqual(result.returncode, 0)

    def test_cli_check_no_marker_returns_0(self):
        result = self._run_cli(
            ["check", "--marker-path", str(self.marker), "--ttl-hours", "24"]
        )
        self.assertEqual(result.returncode, 0)
        self.assertIn("skip=false", result.stdout)

    def test_cli_check_fresh_marker_returns_42(self):
        now = datetime.now(timezone.utc)
        self.marker.write_text(
            json.dumps({"sent_at_iso": now.strftime("%Y-%m-%dT%H:%M:%SZ")})
        )
        result = self._run_cli(
            ["check", "--marker-path", str(self.marker), "--ttl-hours", "24"]
        )
        self.assertEqual(result.returncode, 42)
        self.assertIn("skip=true", result.stdout)

    def test_cli_write_creates_marker(self):
        result = self._run_cli(
            [
                "write",
                "--marker-path",
                str(self.marker),
                "--hito-id",
                "H1",
                "--revision",
                "r1",
                "--resumen",
                "cli write",
                "--recipients-count",
                "1",
            ]
        )
        self.assertEqual(result.returncode, 0, msg=result.stderr)
        self.assertTrue(self.marker.exists())
        data = json.loads(self.marker.read_text(encoding="utf-8"))
        self.assertEqual(data["hito_id"], "H1")
        self.assertEqual(data["recipients_count"], 1)

    def test_cli_write_then_check_roundtrip(self):
        """E2E: write via CLI, luego check via CLI debe devolver 42 (skip)."""
        self._run_cli(
            [
                "write",
                "--marker-path",
                str(self.marker),
                "--hito-id",
                "H1",
                "--revision",
                "r1",
                "--resumen",
                "e2e",
                "--recipients-count",
                "1",
            ],
            check=True,
        )
        result = self._run_cli(
            ["check", "--marker-path", str(self.marker), "--ttl-hours", "24"]
        )
        self.assertEqual(result.returncode, 42)


def _run():
    loader = unittest.TestLoader()
    suite = loader.loadTestsFromModule(sys.modules[__name__])
    runner = unittest.TextTestRunner(verbosity=2)
    result = runner.run(suite)
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(_run())
