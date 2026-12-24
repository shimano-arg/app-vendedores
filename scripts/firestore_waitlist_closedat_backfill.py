#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
firestore_waitlist_closedat_backfill.py — R10 §11 Opt 8 (2026-11-30).

Backfill del campo `closedAt` en la coleccion `revision_waitlist` como
PRECONDICION del feature flag `waitlist_closed_filter` (ver
src/pure/waitlist-query-builder.js).

Problema que resuelve:
  La optimizacion Opt 8 agrega `.where('closedAt','==',null)` al listener
  de `revision_waitlist` para que Firestore descarte server-side ~50% de
  los docs (los cerrados). El problema es que Firestore trata "campo
  ausente" != "campo = null". Docs legacy pre-v1027 que no tienen el
  campo `closedAt` en absoluto NO matchearian el where y quedarian
  escondidos del sidebar — bug critico (pedidos vivos no visibles).

Estrategia:
  1. Dry-run (default): escanea docs y categoriza:
     - closedAt ausente + stage!='consumed' + orden abierta → NECESITA set closedAt=null
     - closedAt ausente + stage='consumed' → NECESITA set closedAt=<timestamp>
       (usamos updatedAt / consumedAt / createdAt como heuristica, en ese orden)
     - closedAt ya definido (null o timestamp) → OK, skip
  2. Apply (--apply): aplica los cambios en lotes.
  3. Verify (--verify): cuenta pre/post y reporta cobertura.

Uso tipico (NO se ejecuta contra prod en este prototipo):
  # 1. Dry-run contra emulador
  export FIRESTORE_EMULATOR_HOST=localhost:8080
  python scripts/firestore_waitlist_closedat_backfill.py --dry-run

  # 2. Revisar el reporte en stdout + archivo CSV (./waitlist_backfill_dryrun.csv)

  # 3. Aplicar
  python scripts/firestore_waitlist_closedat_backfill.py --apply

  # 4. Verificar cobertura post
  python scripts/firestore_waitlist_closedat_backfill.py --verify

Restricciones:
  - stdlib + google-cloud-firestore (ya instalado en el entorno de scripts/).
  - No depende de pytest.
  - Dry-run por default. Produccion SOLO con --apply + flag `--yes-i-know`.
  - Logs a stdout. CSV side-car para auditoria del cambio.

R10 §11 "implementaciones aisladas": este script se entrega listo pero
NO se corre en el worktree. El owner del repo lo ejecuta con auditoria.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import sys
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, Iterable, List, Optional, Tuple

# --- Imports perezosos ---------------------------------------------------- #
# google-cloud-firestore solo se importa si no es dry-run puro offline.
# Esto permite instanciar el script en entornos sin credenciales y pasar
# --self-test para validar la logica pura de categorizacion.


# --- Config --------------------------------------------------------------- #
COLLECTION = "revision_waitlist"
DEFAULT_BATCH_SIZE = 400  # Firestore batch limit 500; margen seguro.
DEFAULT_CSV_PATH = "waitlist_backfill_dryrun.csv"
CLOSED_STAGE = "consumed"

# Marker para docs sin closedAt. No usamos None en Python dict porque None
# es un valor valido ("campo existe y es null"). Usamos un sentinel.
_MISSING = object()


# --- Modelo --------------------------------------------------------------- #
@dataclass
class DocDecision:
    doc_id: str
    stage: Optional[str]
    closed_at_state: str  # 'missing' | 'null' | 'timestamp'
    action: str  # 'skip' | 'set_null' | 'set_timestamp'
    chosen_timestamp_source: Optional[str] = None
    chosen_timestamp_value: Optional[str] = None
    reason: str = ""


@dataclass
class ScanReport:
    total: int = 0
    already_ok_null: int = 0
    already_ok_timestamp: int = 0
    needs_set_null: int = 0
    needs_set_timestamp: int = 0
    decisions: List[DocDecision] = field(default_factory=list)

    def summary(self) -> Dict[str, Any]:
        return {
            "total_docs": self.total,
            "already_ok_null": self.already_ok_null,
            "already_ok_timestamp": self.already_ok_timestamp,
            "needs_set_null": self.needs_set_null,
            "needs_set_timestamp": self.needs_set_timestamp,
            "coverage_pct_pre": (
                round(
                    100.0
                    * (self.already_ok_null + self.already_ok_timestamp)
                    / max(1, self.total),
                    2,
                )
                if self.total
                else 0.0
            ),
        }


# --- Logica pura (testeable sin Firestore) --------------------------------- #
def _get(doc_data: Dict[str, Any], key: str, default=_MISSING) -> Any:
    """Distingue 'ausente' de 'presente con valor None'."""
    if key not in doc_data:
        return default
    return doc_data[key]


def _as_iso(value: Any) -> Optional[str]:
    """Intenta convertir un valor a ISO 8601 string. None si no se puede."""
    if value is None:
        return None
    if isinstance(value, str):
        return value if value else None
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.isoformat().replace("+00:00", "Z")
    # Firestore Timestamp duck-type: tiene .isoformat o .to_datetime.
    if hasattr(value, "isoformat"):
        try:
            return value.isoformat()
        except Exception:
            pass
    if hasattr(value, "ToDatetime"):
        try:
            return value.ToDatetime().isoformat()
        except Exception:
            pass
    return None


def decide_action(doc_id: str, data: Dict[str, Any]) -> DocDecision:
    """
    Decide la accion para un doc segun su shape actual.

    Reglas:
      - `closedAt` presente (null o timestamp) → skip (ya OK).
      - `closedAt` ausente + stage='consumed' → set a timestamp.
        Heuristica orden fuente: consumedAt > updatedAt > createdAt > now().
      - `closedAt` ausente + stage!='consumed' → set a null (doc abierto).
    """
    stage_raw = _get(data, "stage")
    stage = stage_raw if stage_raw is not _MISSING else None
    closed = _get(data, "closedAt")

    if closed is not _MISSING:
        closed_state = "null" if closed is None else "timestamp"
        return DocDecision(
            doc_id=doc_id,
            stage=stage if stage is not _MISSING else None,
            closed_at_state=closed_state,
            action="skip",
            reason="closedAt ya definido",
        )

    # closedAt ausente.
    if stage == CLOSED_STAGE:
        # Doc consumido pero sin closedAt. Buscar timestamp en orden de preferencia.
        for src_key in ("consumedAt", "updatedAt", "createdAt"):
            candidate = _get(data, src_key, default=_MISSING)
            if candidate is _MISSING or candidate is None:
                continue
            iso = _as_iso(candidate)
            if iso:
                return DocDecision(
                    doc_id=doc_id,
                    stage=stage,
                    closed_at_state="missing",
                    action="set_timestamp",
                    chosen_timestamp_source=src_key,
                    chosen_timestamp_value=iso,
                    reason=f"stage=consumed sin closedAt; fuente heuristica={src_key}",
                )
        # Sin ningun timestamp disponible → usar now() con comentario claro.
        now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        return DocDecision(
            doc_id=doc_id,
            stage=stage,
            closed_at_state="missing",
            action="set_timestamp",
            chosen_timestamp_source="backfill_now",
            chosen_timestamp_value=now_iso,
            reason="stage=consumed sin ningun timestamp fuente; usando now() como fallback",
        )

    # Doc abierto sin closedAt: set a null.
    return DocDecision(
        doc_id=doc_id,
        stage=stage if stage is not _MISSING else None,
        closed_at_state="missing",
        action="set_null",
        reason="orden abierta sin closedAt; set=null para que where() la capture",
    )


def build_scan_report(docs: Iterable[Tuple[str, Dict[str, Any]]]) -> ScanReport:
    """Aplica decide_action sobre todos los docs y acumula contadores."""
    rep = ScanReport()
    for doc_id, data in docs:
        rep.total += 1
        dec = decide_action(doc_id, data)
        rep.decisions.append(dec)
        if dec.action == "skip":
            if dec.closed_at_state == "null":
                rep.already_ok_null += 1
            else:
                rep.already_ok_timestamp += 1
        elif dec.action == "set_null":
            rep.needs_set_null += 1
        elif dec.action == "set_timestamp":
            rep.needs_set_timestamp += 1
    return rep


# --- Self-test offline ---------------------------------------------------- #
def run_self_test() -> int:
    """Ejercita decide_action con casos conocidos. Sale 0 si todo pasa."""
    cases = [
        # (nombre, data, expected_action, expected_source)
        ("abierto sin closedAt", {"clientName": "A"}, "set_null", None),
        (
            "abierto con closedAt=null",
            {"clientName": "A", "closedAt": None},
            "skip",
            None,
        ),
        (
            "consumed sin closedAt con updatedAt",
            {"stage": "consumed", "updatedAt": "2026-11-01T10:00:00Z"},
            "set_timestamp",
            "updatedAt",
        ),
        (
            "consumed sin closedAt con consumedAt (preferido)",
            {
                "stage": "consumed",
                "updatedAt": "2026-11-05",
                "consumedAt": "2026-11-01",
            },
            "set_timestamp",
            "consumedAt",
        ),
        (
            "consumed sin closedAt y sin timestamps → now()",
            {"stage": "consumed"},
            "set_timestamp",
            "backfill_now",
        ),
        (
            "ya tiene closedAt ISO → skip",
            {"stage": "consumed", "closedAt": "2026-11-24T17:31:46Z"},
            "skip",
            None,
        ),
        ("doc vacio (edge)", {}, "set_null", None),
    ]
    fails = []
    for name, data, exp_action, exp_source in cases:
        d = decide_action("x", data)
        if d.action != exp_action:
            fails.append(f"[FAIL] {name}: action={d.action} esperado={exp_action}")
            continue
        if exp_source and d.chosen_timestamp_source != exp_source:
            fails.append(
                f"[FAIL] {name}: source={d.chosen_timestamp_source} esperado={exp_source}"
            )
    if fails:
        for f in fails:
            print(f, file=sys.stderr)
        return 1
    # Scan report agregado.
    docs = [(name, d) for (name, d, *_rest) in cases]
    rep = build_scan_report(docs)
    print(json.dumps(rep.summary(), indent=2))
    print(f"[self-test] OK ({len(cases)} casos)")
    return 0


# --- Firestore client (perezoso) ------------------------------------------ #
def _get_firestore_client():
    try:
        from google.cloud import firestore  # type: ignore
    except ImportError:
        print(
            "ERROR: `google-cloud-firestore` no instalado. "
            "`pip install google-cloud-firestore` o usar --self-test.",
            file=sys.stderr,
        )
        sys.exit(2)
    return firestore.Client()


def _iter_waitlist_docs(client) -> Iterable[Tuple[str, Dict[str, Any]]]:
    """Itera docs de revision_waitlist. Devuelve (doc_id, data_dict)."""
    for doc in client.collection(COLLECTION).stream():
        data = doc.to_dict() or {}
        yield doc.id, data


def _write_csv(rep: ScanReport, path: str) -> None:
    with open(path, "w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow(
            [
                "doc_id",
                "stage",
                "closed_at_state",
                "action",
                "timestamp_source",
                "timestamp_value",
                "reason",
            ]
        )
        for d in rep.decisions:
            writer.writerow(
                [
                    d.doc_id,
                    d.stage or "",
                    d.closed_at_state,
                    d.action,
                    d.chosen_timestamp_source or "",
                    d.chosen_timestamp_value or "",
                    d.reason,
                ]
            )


def _apply(client, rep: ScanReport, batch_size: int) -> Dict[str, int]:
    """Aplica los cambios en lotes. Retorna contadores por accion aplicada."""
    try:
        from google.cloud import firestore  # type: ignore
    except ImportError:
        print("ERROR: google-cloud-firestore requerido para --apply.", file=sys.stderr)
        sys.exit(2)

    applied = {"set_null": 0, "set_timestamp": 0, "errors": 0}
    batch = client.batch()
    in_batch = 0
    for dec in rep.decisions:
        if dec.action == "skip":
            continue
        ref = client.collection(COLLECTION).document(dec.doc_id)
        if dec.action == "set_null":
            batch.update(ref, {"closedAt": None})
        elif dec.action == "set_timestamp":
            # closedAt como ISO string (el callback cliente tolera string y Timestamp).
            batch.update(
                ref,
                {
                    "closedAt": dec.chosen_timestamp_value,
                    "closedAtSource": dec.chosen_timestamp_source,
                    "closedAtBackfilledBy": "firestore_waitlist_closedat_backfill_r10_opt8",
                },
            )
        in_batch += 1
        if in_batch >= batch_size:
            try:
                batch.commit()
                applied[dec.action] = applied.get(dec.action, 0) + in_batch
            except Exception as exc:  # noqa: BLE001
                print(f"[apply] ERROR commit batch: {exc}", file=sys.stderr)
                applied["errors"] += in_batch
            batch = client.batch()
            in_batch = 0
    if in_batch:
        try:
            batch.commit()
        except Exception as exc:  # noqa: BLE001
            print(f"[apply] ERROR commit final: {exc}", file=sys.stderr)
            applied["errors"] += in_batch
    return applied


def _verify(client) -> Dict[str, int]:
    """Cuenta docs post-backfill por estado del closedAt. Lee todo (no es cheap)."""
    counts = {"total": 0, "closed_at_null": 0, "closed_at_set": 0, "missing": 0}
    for _doc_id, data in _iter_waitlist_docs(client):
        counts["total"] += 1
        if "closedAt" not in data:
            counts["missing"] += 1
        elif data["closedAt"] is None:
            counts["closed_at_null"] += 1
        else:
            counts["closed_at_set"] += 1
    counts["coverage_pct"] = round(
        100.0 * (counts["closed_at_null"] + counts["closed_at_set"]) / max(1, counts["total"]),
        2,
    )
    return counts


# --- CLI ------------------------------------------------------------------ #
def _build_argparser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="firestore_waitlist_closedat_backfill",
        description="Backfill closedAt para revision_waitlist (R10 §11 Opt 8).",
    )
    g = p.add_mutually_exclusive_group()
    g.add_argument("--dry-run", action="store_true", help="(default) solo reporta; no escribe.")
    g.add_argument("--apply", action="store_true", help="Aplica los updates a Firestore.")
    g.add_argument("--verify", action="store_true", help="Cuenta cobertura post-backfill.")
    g.add_argument("--self-test", action="store_true", help="Ejercita logica pura sin Firestore.")
    p.add_argument(
        "--yes-i-know",
        action="store_true",
        help="Requerido para --apply. Confirma que se entiende el impacto.",
    )
    p.add_argument(
        "--batch-size",
        type=int,
        default=DEFAULT_BATCH_SIZE,
        help=f"Tamano de lote Firestore (default {DEFAULT_BATCH_SIZE}).",
    )
    p.add_argument(
        "--csv",
        default=DEFAULT_CSV_PATH,
        help=f"Ruta del CSV auditor (default {DEFAULT_CSV_PATH}).",
    )
    return p


def main(argv: Optional[List[str]] = None) -> int:
    args = _build_argparser().parse_args(argv)

    if args.self_test:
        return run_self_test()

    if args.apply and not args.yes_i_know:
        print(
            "ERROR: --apply requiere --yes-i-know. Este script escribe en Firestore.",
            file=sys.stderr,
        )
        return 2

    client = _get_firestore_client()

    if args.verify:
        counts = _verify(client)
        print(json.dumps(counts, indent=2))
        return 0

    # Scan primero (dry-run y apply comparten este paso).
    print(f"[scan] Leyendo coleccion `{COLLECTION}`...")
    rep = build_scan_report(_iter_waitlist_docs(client))
    print(json.dumps(rep.summary(), indent=2))
    _write_csv(rep, args.csv)
    print(f"[scan] CSV auditor: {args.csv}")

    if args.apply:
        print("[apply] Aplicando cambios...")
        applied = _apply(client, rep, args.batch_size)
        print(json.dumps(applied, indent=2))
        print("[apply] Done. Correr --verify para confirmar cobertura.")
        return 0

    # Dry-run (default).
    print("[dry-run] NO se escribio nada. Correr con --apply --yes-i-know para aplicar.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
