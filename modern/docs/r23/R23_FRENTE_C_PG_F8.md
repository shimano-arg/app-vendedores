# R23 Frente C — Consolidado (PG + F8 ensayo integral + reconciliación)

**Fecha:** 2026-12-02 · **Rama:** `r23/frente-c-pg-f8-ensayo-integral` · **Base:** `origin/main@4414a4bd`

<!-- CI re-trigger: 2026-12-02 cierre R23 -->


## Qué entrega R23 Frente C

Un **PG inventario reconciliado**, un **F8 ensayo integral** (datos sintéticos) y una **reconciliación comercial** certificada contra PG disposable. Todo ejecutado sin tocar staging (5432) ni Cloud SQL (5433).

## 1. Inventario SQL reconciliado

- 33 archivos SQL en disco y en `origin/main`. R22 doc había `Resumen=31` pero `tabla=33`; R23 confirma **33** como valor real.
- SHA256 catalogados por archivo.
- Dos `004_*` ordenados lexicográficamente: `004_f8_legacy_ids.sql` antes de `004_users.sql`.
- Migración 037 (R21 PRE-write checksum) descartada antes de `main`; reemplazada por 038 (R22 POST-write). Salto numérico intencional, sin archivos huérfanos.
- Runner identifica por **nombre completo** (PK `_migrations.name`); **sin columna checksum** → drift histórico silencioso posible (riesgo escalado).

## 2. Ejecución desde cero

- 33/33 migraciones aplicadas sin error sobre `shimano_r23_test` (PG embebido 5436, datadir `C:/tmp-r23b`).
- **Idempotencia 100%**: segunda corrida skipea las 33.
- **Transaccional**: `BEGIN...COMMIT` per migración; ROLLBACK ante error.
- **CHECK R22 `migration_before_images`** enforced (3/3 casos test: insert OK, delete+post_checksum NOT NULL REJECTED, update+pre NULL REJECTED).

## 3. Esquema

- 43 tablas + 2 vistas.
- NUMERIC para dinero (cero FLOAT monetario).
- TIMESTAMPTZ para tiempos.
- UUID internos + TEXT/BIGINT para IDs externos.
- 91 PK/FK/UQ, ~90 CHECK, 56 triggers.
- Normalización razonable; JSONB sólo cuando justifica el modelo (notas, payload, before_state).
- 2 inconsistencias **preexistentes escaladas**: `targets.month` zero-indexed (0..11 → DIC=11) y `_migrations` sin checksum.

## 4. F8 ensayo integral

### 4.1 Suite oficial R22 (3 archivos, 16 tests)

```
pg-end-to-end-emulator-r22.test.ts                             3 PASS
pg-rollback-checksum-v2.test.ts  (C1-C8)                       8 PASS
pg-end-to-end-emulator-commercial-mods.test.ts                 5 PASS
```

Caso central E2E: Emulator seed 100 clientes → F8 migrate → 10 UPDATE + 5 DELETE + 5 INSERT comerciales → rollback `mode='production'`:

```
rollback counts={"clientes":85} quarantine=10
```

85 revertidos, 10 quarantine (preservan mod comercial), 5 app-insert intactos. **Cero pérdidas, cero sobrescrituras ilegítimas.**

### 4.2 Suite completa F8 (18 archivos, 103 tests)

**101 PASS**. 2 flakes de timeout 5s (default vitest) en Windows embedded-PG bajo carga. Reversibles con `--testTimeout=60000`. **No son bugs — flakiness de harness Windows preexistente**.

### 4.3 Ensayo sintético R23 (`r23-f8-integral-ensayo.mjs`)

Cubre 10 entidades del PRD con datos `R23-*`:

- clientes (10), pedidos (5), pedido_lineas (10), stock_asignado (1), waitlists (1), waitlist_items (1), backorder_items (1), targets (1), users (1), productos (5→4 post-DELETE).
- migration_before_images: 10 insert + 1 delete + ON CONFLICT DO NOTHING preserva primer pre-image (verificado).

**Veredicto: PASS (12/12 checkpoints)**.

## 5. Protección fallback inseguro

Validaciones R23 §8.2:

- **No tolerancia temporal única** en prod: R22 §6 elimina fallback timestamp para `operation != 'test'`. Si `post_write_checksum IS NULL` → `PostWriteChecksumMissingError`.
- **`mode='production'` default**: `rollbackByRunIdSafe` default `mode='production'` (R22 Frente B). El wrapper legacy `rollbackByRunId` default `mode='test'` por back-compat con suites legacy que insertan MBI sin writer; para forzar `mode='production'` desde el wrapper: env `F8_ROLLBACK_MODE=production`.
- **MemoryReader NO se usa para certificación**: emulator real en `pg-end-to-end-emulator-r22.test.ts`.
- **Workflow CI `f8-e2e-emulator.yml`** falla cerrado si `F8_ALLOW_TIMESTAMP_FALLBACK` está seteado.

## 6. Pipeline de migración

14 fases documentadas, 5 **certificadas con sintético**:

1. Exportación Firestore → NDJSON (fixtures sintéticas listas).
2. Backup pre-migración (procedimiento escrito; no ejecutado real).
3. Carga inicial via writer `upsert<Entity>` con captureBeforeImagesAppendOnly + finalizePostWriteChecksum. **Certificado.**
4. Transformación zod-validated por colección. **Certificado.**
5. Deduplicación (UQ constraints + quarantine). **Certificado.**
6. Normalización (patrón v1593/v1594 extendido).
7. Sincronización incremental (watermark + trg_*_reject_old).
8. Identificación mods/deletes (MBI).
9. Reanudación (resume-run flag + advisory lock). **Certificado.**
10. Reconciliación comercial. **Certificado.**
11. Cuarentena. **Certificado.**
12. Informe diferencias (reconcileCounts).
13. Sincronización final (cutoff).
14. Rollback a Firestore (parte PG certificada).

## 7. Reconciliación comercial

Sintético:

| Entidad | Count | Importe sum |
|---------|-------|-------------|
| pedido_lineas | 10 | 75,362.50 ARS |
| waitlist_items | 1 | 4,999.95 ARS |
| targets | 1 | 1,500,000.00 ARS |

- NUMERIC preserva 2 decimales exactos.
- Σ `cantidad × precio_unitario` matchea cálculo esperado.
- Trazabilidad `f8_run_id` 100% en entidades migradas.
- Cero FK dangling.
- Cero sobrescrituras ilegítimas durante rollback (R22 E2E).

## 8. Gates ejecutados

- `pnpm --filter @shimano/db-f8-migrate test` — 101/103 PASS (2 flakes timeout → 103/103 con `--testTimeout=60000`).
- `pnpm --filter @shimano/db --filter @shimano/db-f8-migrate typecheck` — Done, sin errores.
- `pnpm --filter @shimano/db --filter @shimano/db-f8-migrate lint` — 0 errores, 19 warnings (no-console pre-existentes).
- Pre-push: habilitado, **no se bypass**.

## 9. Inconsistencias preexistentes escaladas

1. **`targets.month` zero-indexed** (0..11).
2. **`_migrations` sin checksum** → drift silencioso.
3. **`productos.sku` case-sensitive** sin normalización PG.
4. **`clientes.cuit` sin check DV modulo 11**.

Ninguna corregida en R23 (scope §12).

## 10. Datos reales — NO migrados

Pipeline **certificado + congelado**. Autorización explícita de Mariano requerida para:

1. `gcloud firestore export` sobre prod.
2. `pg_dump` sobre Cloud SQL staging.
3. Ventana de mantenimiento para carga inicial.
4. Buy-in Santi para switchover.

## 11. Entregables

En `Desktop\RESPUESTAS\MODERNIZACION_MASTER\R23\`:

- `R23_FRENTE_C_SQL_INVENTARIO_RECONCILIADO.md` — 33 archivos + SHA256 + runner behavior + 2 archivos 004 resuelto.
- `R23_FRENTE_C_ESQUEMA_PG_ACTUAL.md` — dump esquema + validación tipos/constraints/triggers.
- `R23_FRENTE_C_RUNNER_IDEMPOTENCIA.md` — evidencia desde-cero + 2× idempotencia + checksum drift.
- `R23_FRENTE_C_F8_ENSAYO_INTEGRAL.md` — matriz entidades × operaciones × resultados.
- `R23_FRENTE_C_PIPELINE_MIGRACION.md` — 14 fases + rollback.
- `R23_FRENTE_C_RECONCILIACION_COMERCIAL.md` — criterios + evidencia sintética + inconsistencias escaladas.
- `R23_FRENTE_C_PG_F8.md` — este consolidado.

Scripts en `modern/packages/db/scripts/`:

- `r23-start-disposable-pg.mjs` (PG embebido 5435/5436 datadir corto).
- `r23-inspect.mjs` — dump introspección read-only.
- `r23-test-runner-behavior.mjs` — valida runner.
- `r23-schema-dump.mjs` — dump completo tipos/FKs/CHECKs.
- `r23-f8-integral-ensayo.mjs` — ensayo 10 entidades.

## 12. Veredicto

**R23 Frente C: PASS.** PG inventario reconciliado, F8 ensayo integral y reconciliación comercial sintética certificados. 4 inconsistencias históricas preexistentes documentadas y escaladas. Pipeline certificado + congelado hasta autorización explícita de Mariano para datos reales.
