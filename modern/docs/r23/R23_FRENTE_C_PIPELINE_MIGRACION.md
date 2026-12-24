# R23 Frente C — Pipeline de migración Firestore → PostgreSQL

**Fecha:** 2026-12-02
**Scope:** R23 §8.4 — preparar y certificar con datos sintéticos (NO migrar datos reales sin autorización explícita).

## Pipeline certificado

### Fase 1 — Exportación inicial (Firestore → NDJSON)

**Herramienta prevista:** `gcloud firestore export` + conversión NDJSON por colección.

**Scope:** colecciones del PRD — `clientes`, `pedidos`, `pedido_lineas`, `stock_asignado`, `waitlists`, `waitlist_items`, `backorder`, `repartos`, `reparto_items`, `vendedores`, `productos`, `targets`, `target_altas`, `visits`, `tasks`, `notifications`, `forecast_*`, `client_buyer_stats_*`, `users`, `stock_snapshots`.

**Estado R23:** fixtures sintéticas preparadas en `packages/db/migrations/f8-migrate/fixtures/` (JSON por colección, scope 10–100 docs cada una). Reader para prod real: `firestore-reader.ts` (API Admin SDK) + `firestore-reader-emulator.ts` (test). **NO se ejecuta contra Firestore productivo en R23.**

### Fase 2 — Backup pre-migración

**Pre-requisito antes de cargar datos reales:**
1. `gcloud firestore export gs://shimano-firestore-backups/f8-$(date +%s)/` — snapshot completo.
2. `pg_dump` de la DB target (shadow para migración) → `gs://shimano-pg-backups/f8-pre/$(date +%s).dump`.
3. `_migrations` state snapshot: `SELECT * FROM _migrations ORDER BY name` → snapshot file.

Scripts de referencia:
- `packages/db/scripts/pg-cert-migrate-pipelines.ts` (R18 Frente E) — framework de pipelines.

### Fase 3 — Carga inicial (NDJSON → PG via COPY/batch)

**Writer:** `packages/db/migrations/f8-migrate/src/pg-writer.ts` — 20 funciones `upsert<Entity>` (clientes, vendedores, productos, pedidos, pedido_lineas, stock, buyer_stats_*, forecast_*, targets, target_altas, visits, visit_photos, tasks, notifications).

**Patrón append-only R22:**

```typescript
await captureBeforeImagesAppendOnly(client, 'tabla', pkJson, beforeRow, operation);
// ON CONFLICT (run_id, table_name, (pk_json::text)) DO NOTHING
// preserva PRIMER pre-image en multi-UPSERT intra-run.

await client.query('INSERT INTO tabla ... ON CONFLICT ... DO UPDATE ...');

await finalizePostWriteChecksum(client, 'tabla', pkJson, postChecksum, operationSequence);
// UPDATE in-place sobre la row MBI del append-only.
```

**TX semantics:** cada entity-level operation está en una TX propia. Rollback intra-TX no afecta otras entidades.

### Fase 4 — Transformación (mapping documented)

Mapping Firestore doc → PG row por colección en `packages/db/migrations/f8-migrate/src/collections/*.ts`:

- `clientes.ts` — Firestore `clientes/{id}` → PG `clientes` + geo FKs.
- `pedidos.ts` — Firestore `pedidos/{id}` + subcolección `lines` → PG `pedidos` + `pedido_lineas`.
- `vendedores.ts` — Firestore `vendedores/{id}` → PG `vendedores`.
- `productos.ts` — Firestore `productos/{sku}` → PG `productos` + `familias`/`subfamilias` denormalizados.
- `stock-snapshots.ts` — Firestore `stock_snapshots/{ts}` → PG `stock_snapshots`.
- `buyer-stats.ts` — Firestore `clientes/{id}/stats` → PG 4 tablas (`client_buyer_stats` + 3 sub-tablas window/top_sku/top_categoria).
- `forecast.ts` — Firestore `forecast/{v}/*` → PG `forecast_run`/`forecast_subfamilia_output`/`forecast_point`/`forecast_config`.
- `targets.ts` — Firestore `targets/{v}/{m}` → PG `targets` + `target_altas` + `target_altas_items`.
- `visits.ts` — Firestore `visits/{id}` + `photos` → PG `visits` + `visit_photos`.
- `tasks.ts` — Firestore `tasks/{id}` → PG `tasks`.
- `notifications.ts` — Firestore `notifications/{id}` → PG `notifications`.

Validaciones con `zod` en `zod-schemas.ts` — cada doc Firestore se valida pre-write. Falla validación → `migration_quarantine` con payload + reason.

### Fase 5 — Deduplicación controlada

Casos conocidos:

- **clientes por SAP CardCode**: UQ `uq_clientes_card_code`. Si Firestore tiene duplicados por normalización histórica, el UPSERT ON CONFLICT (card_code) consolida; el loser queda en `migration_quarantine` con reason=`duplicate_cardcode_merged`.
- **pedidos por legacy_firestore_id**: UQ `uq_pedidos_legacy_id`. Mismo patrón.
- **notifications por idempotency_key**: UQ `uq_notifications_idempotency`. Previene re-envío por retry.

### Fase 6 — Normalización (R22 v1593/v1594 pattern)

Aplicado para STOCK_MAP y PRICE_LIST_MAP (uppercase keys). Extender al pipeline F8:

- `productos.sku` → UPPER (ya consistente en SAP).
- `clientes.card_code` → trim + UPPER (si Firestore tiene inconsistencias).
- `vendedores.id` → trim + no-UPPER (son códigos tipo V-0001 case-sensitive).

Ver: `packages/db/src/schema.ts` para los adaptadores.

### Fase 7 — Sincronización incremental

**Patrón post-carga inicial:**

1. Watermark: `MAX(source_updated_at) FROM <tabla>`.
2. Query Firestore con `where('updatedAt', '>', watermark)`.
3. Batch UPSERT con el mismo flow `captureBeforeImagesAppendOnly` → UPSERT → `finalizePostWriteChecksum`.
4. Triggers PG anti-stale (`trg_<tbl>_reject_old`) rechazan UPDATE si `new.source_updated_at < existing.source_updated_at`.

### Fase 8 — Identificación modificaciones/eliminaciones

- UPDATE: diff `before_state` vs current → log en `migration_log`.
- DELETE: Firestore doc desaparece → `pg-writer.ts.markDeleted()` (set `deleted_at=NOW()`, state='deleted') + MBI op=delete.

**No se usa hard-DELETE en pipeline incremental** — tombstones permiten rollback.

### Fase 9 — Reanudación (checkpoint)

`config.ts` — flag `--resume-run=<uuid>`:

- Lee `listCompletedCollections(pool, runId)` → Set de collections 'ok'.
- Skip esas, procesa pendientes.
- Advisory lock `tryAcquireRunLock(pool, runId)` evita 2 corridas simultáneas con mismo run_id.

### Fase 10 — Reconciliación comercial

Ver `R23_FRENTE_C_RECONCILIACION_COMERCIAL.md` — criterios + evidencia sintética.

### Fase 11 — Cuarentena

`flushQuarantine(pool)` escribe en `migration_quarantine`:

- Rows que fallaron validación zod.
- Rows con FK dangling (cliente referenciado por pedido no existe).
- Rows con current_checksum mismatch durante rollback.
- Rows con `post_write_checksum IS NULL` + `mode='production'` → throw `PostWriteChecksumMissingError`, row no se procesa, NO queda en MBI inconsistente.

### Fase 12 — Informe diferencias

`reconcileCounts(pool, runId)` genera:

```json
{
  "clientes":          { "in": 500, "out": 498, "quarantine": 2 },
  "pedidos":           { "in": 1200, "out": 1200, "quarantine": 0 },
  "pedido_lineas":     { "in": 3600, "out": 3598, "quarantine": 2 },
  ...
}
```

### Fase 13 — Sincronización final (cutoff)

1. Freeze app writes (modo mantenimiento ~5 min).
2. Última corrida incremental.
3. Switchover: readers/writers apuntan a PG.
4. Firestore read-only por N días (período de contingencia).

### Fase 14 — Rollback a Firestore

**Capability presente**: `rollbackByRunId(pool, runId)` (o `rollbackByRunIdSafe` con `mode='production'`).

**Pasos reales de rollback multi-fase a Firestore:**

1. `rollbackByRunIdSafe(pool, {runId, mode:'production'})` → restaura filas F8 en PG (o quarantine si cambio comercial).
2. Exportar PG → NDJSON para re-ingestar a Firestore (Fase 1 inversa).
3. Firestore batch write con tombstones para los docs insertados post-cutoff en PG.

**R23 valida (1)**. Las fases (2) y (3) requieren Firestore live — fuera de scope.

## Scripts R23 para el pipeline

- `packages/db/scripts/r23-start-disposable-pg.mjs` — PG embebido R23 en puerto configurable.
- `packages/db/scripts/r23-inspect.mjs` — dump introspección read-only.
- `packages/db/scripts/r23-test-runner-behavior.mjs` — valida runner (idempotencia, TX, drift).
- `packages/db/scripts/r23-schema-dump.mjs` — dump completo tipos/FKs/CHECKs/triggers.
- `packages/db/scripts/r23-f8-integral-ensayo.mjs` — ensayo sintético 10 entidades.

## Qué NO se ejecuta en R23

- **No se exporta Firestore real** (requiere autorización + `gcloud firestore export` sobre `shimano-crm-prod`).
- **No se cargan datos reales** (scope §9 R23: "NO extraer, copiar, migrar o modificar nuevos conjuntos de datos comerciales reales sin autorización expresa").
- **No se activa switchover** (requiere ventana de mantenimiento + buy-in).
- **No se activan escrituras SAP** (restricción §12 R23).

## Solicitud al final (R23 §8.6)

Al término de R23, ante cada fase del pipeline certificada con sintético, **Mariano debe autorizar explícitamente** la ejecución con datos reales:

1. Autorización para `gcloud firestore export` (Fase 1).
2. Autorización para `pg_dump` sobre Cloud SQL staging (Fase 2).
3. Ventana de mantenimiento aprobada para carga inicial (Fase 3).
4. Buy-in Santi para switchover (Fase 13).

Hasta esa autorización, el pipeline queda **certificado + congelado**.
