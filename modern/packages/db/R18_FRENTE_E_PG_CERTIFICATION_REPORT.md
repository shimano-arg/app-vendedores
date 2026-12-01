# R18 Frente E — PG Certification Report

Ejecución real contra PostgreSQL 16.16 embebido (locale C, UTF-8), no
emulación ni static text. Baseline `origin/main` @ `e85b6f7b` (post R18 A/B/C/D).

Rama: `feat/r18-frente-e-pg-certification-20261201`
Fecha: 2026-12-01
Puerto PG local: 5439 (configurable vía `POSTGRES_PORT`).

## 1. Setup

- Worktree aislado `.claude/worktrees/r18-frente-e-pg-cert`.
- `pnpm install` + `pnpm --filter @shimano/db run pg:start` levantan PG
  embebido user-space (sin Docker, sin admin).
- `pnpm --filter @shimano/db run migrate` aplica 29 migraciones SQL
  001–032 (005–008 inexistentes históricamente) con tracking en tabla
  `_migrations`.

```
[migrate] server: PostgreSQL 16.16, compiled by Visual C++ build 1944, 64-bit
[migrate] encoding=UTF8 datcollate=C datctype=C
[migrate] applied 032_sap_outbox.sql
[migrate] done
```

## 2. R17 Frente A — 12 assertions REQUIRE_PG=1 (shipped PR #1537)

Ejecutadas con `REQUIRE_PG=1 POSTGRES_PORT=5439 pnpm --filter @shimano/db
exec vitest run __tests__/r17_frente_a_integration.test.ts`. Resultado:
**12 / 12 PASS** (en 1.21 s wall-clock).

| # | Assertion | Resultado | Evidencia |
|---|-----------|-----------|-----------|
| 1 | `provincias` >= 24 AR + `localidades` >= 50 | PASS | `SELECT COUNT(*)` → 24 / 51 |
| 2 | Trigger `assert_geo_coherence` rechaza mismatch provincia | PASS | UPDATE con provincia AR-B + localidad Córdoba (AR-X) → EXCEPTION `check_violation` |
| 3 | Depósitos `11` y `12` seeded (`fisico`, `transito`) | PASS | tabla `depositos` 2 filas con tipos correctos |
| 4 | `familias.marca` CHECK enum enforced | PASS | INSERT `marca='INVALID'` → EXCEPTION check |
| 5 | `clientes.sync_status` default `'unknown'` (NO `'ok'`) | PASS | column_default = `'unknown'::text` |
| 6 | `prevent_stale_sync_overwrite` ignora source_updated_at older | PASS | UPDATE con 2024 contra NOW existente → OLD retornado |
| 7 | `target_altas_items` PK composite rechaza duplicado | PASS | 2º INSERT mismo (vendedor,year,month,cliente) → `duplicate key` |
| 8 | VIEW `target_altas_legacy` devuelve array por (v,y,m) | PASS | `alta_ids TEXT[]` populado |
| 9 | `factura_referencias` PK (doc_type, doc_num, series) rechaza dup | PASS | 2º INSERT mismo trío → `duplicate key` |
| 10 | `client_buyer_stats_top_sku` UNIQUE sku × ventana (PR-027) | PASS | 2º INSERT mismo (card_code, window_months, sku) → `uq_buyer_top_sku_card_window_sku` |
| 11 | Índices PR-029 presentes con columnas correctas | PASS | `idx_pedidos_state_vendedor (state, vendedor_id)`, `idx_pedido_lineas_pedido_id_estado (pedido_id, estado)` |
| 12 | Idempotencia: re-aplicar 028 no falla (ADD COLUMN IF NOT EXISTS) | PASS | segundo pool.query(sql_028) resolves |

## 3. R18 Frente E — 17 assertions nuevas

Ejecutadas con `REQUIRE_PG=1 POSTGRES_PORT=5439 pnpm --filter @shimano/db
exec vitest run __tests__/r18_frente_e_pg_cert_integration.test.ts`.
Resultado: **17 / 17 PASS** (en 762 ms wall-clock).

### 3.1 Categoría PK + FK + UNIQUE (5 assertions)

| Assertion | Métrica | Resultado |
|-----------|---------|-----------|
| Inventario PK: >= 30 tablas con PK; 13 core cubiertas (clientes, productos, pedidos, pedido_lineas, provincias, localidades, depositos, familias, subfamilias, notifications, target_altas_items, factura_referencias, vendedores) | 41 tablas con PK | PASS |
| FK total count >= 40 | 46 FKs declaradas | PASS |
| FK runtime: `pedidos.cliente_id` → `clientes(id)` RESTRICT rechaza huérfano | EXCEPTION `foreign_key_violation` | PASS |
| UNIQUE runtime: `provincias(codigo)` PK rechaza duplicado | EXCEPTION `duplicate key` | PASS |
| UNIQUE runtime: `localidades (provincia_codigo, nombre)` rechaza duplicado | EXCEPTION `duplicate key` | PASS |

### 3.2 Categoría CHECK + NOT NULL (4 assertions)

| Assertion | Resultado |
|-----------|-----------|
| CHECK: `provincias.codigo` rechaza char_length 1 | EXCEPTION `check_violation` |
| CHECK: `productos.precio_lista` NUMERIC(14,2) rechaza > 14 dígitos enteros | EXCEPTION `numeric field overflow` |
| NOT NULL: `pedidos.cliente_id` rechaza NULL | EXCEPTION `null value in column ... violates not-null` |
| CHECK enum: `familias.marca` rechaza valor fuera de {SHIMANO,PESCA,BIKE,OTROS} | EXCEPTION `check_violation` |

### 3.3 Categoría Triggers de integridad (4 assertions)

| Assertion | Resultado |
|-----------|-----------|
| Trigger `assert_geo_coherence` previene provincia ≠ localidad.provincia (UPDATE AR-B + Rosario AR-S) | EXCEPTION `provincia_codigo=AR-B no coincide con localidades.provincia_codigo=AR-S` |
| Trigger `assert_catalogo_coherence` previene familia_codigo ≠ subfamilia.familia_codigo | EXCEPTION `familia_codigo=FAM-R18-B no coincide con subfamilias.familia_codigo=FAM-R18-A` |
| FK depositos: INSERT `pedido_lineas` con `deposito_codigo='99'` inexistente → reject | EXCEPTION `foreign_key_violation` |
| Referencias SKU: `pedido_lineas.sku` NO tiene FK dura (R17 §4 PR-021 decisión preservada) | INSERT con SKU inexistente ACEPTADO; validación en capa app (`pedido-split.js` legacy). Test verifica además que `pg_constraint` no tiene FK a productos |

### 3.4 Categoría Concurrencia (1 assertion)

| Assertion | Resultado |
|-----------|-----------|
| 2 writers paralelos a `notifications (target_uid, idempotency_key)` → 1 insert, 1 conflict | `Promise.allSettled` confirma `fulfilled=1 + rejected=1` con error `/duplicate key|unique/i` |

### 3.5 Categoría Frescura (1 assertion)

| Assertion | Resultado |
|-----------|-----------|
| `prevent_stale_sync_overwrite` ignora UPDATE con `source_updated_at` older | UPDATE con 2024-01-01 contra existente 2026-11-30 → fila preservada; `razon_social` NO cambia |

### 3.6 Categoría Volumetría schema (2 assertions)

| Assertion | Resultado |
|-----------|-----------|
| >= 40 tablas BASE TABLE en `public` | 41 tablas | PASS |
| >= 400 CHECK constraints | 483 CHECK constraints | PASS |

## 4. Backfill sintético R18 §5

Dos scripts en `modern/packages/db/scripts/`. Todos los registros generados
pasan triggers y constraints (R17 §4 PR-021: **NO fuzzy automático**, mapping
explícito en código).

### 4.1 `backfill-synthetic-geo.ts`

```json
{
  "script": "backfill-synthetic-geo",
  "rows_total": 10,
  "inserted": 10,
  "updated": 0,
  "rejected": 0,
  "inconsistent": 0,
  "trigger_assert_geo_coherence_passed": true
}
```

Resultado: **10/10 insertados, 0 rechazados, 0 inconsistentes**. 10 clientes
`C-synth-001..010` cubren 4 provincias (AR-C, AR-B, AR-X, AR-S) × localidades
pre-seedeadas (Palermo, Belgrano, La Plata, Quilmes, Córdoba, Rosario, Santa
Fe, Mar del Plata, Villa María, Rafaela). Trigger `assert_geo_coherence`
valida cada INSERT.

### 4.2 `backfill-synthetic-target-altas.ts`

```json
{
  "script": "backfill-synthetic-target-altas",
  "rows_total": 10,
  "inserted": 10,
  "conflict": 0,
  "rejected": 0,
  "present_after": 10,
  "pk_composite_passed": true
}
```

Resultado: **10/10 insertados**. Un vendedor sintético `V-synth-R18E` + 10
filas `target_altas_items` (year=2026, month=0..9, cliente=C-synth-00N). PK
compuesta `(vendedor_id, year, month, cliente_id)` enforced.

## 5. Migración base vacía Y esquema anterior

Script `modern/packages/db/scripts/pg-cert-migrate-pipelines.ts` crea dos
bases nuevas (`pipeline1_full` y `pipeline2_incr`), aplica:

- Pipeline 1: migraciones 001–032 completas desde base vacía.
- Pipeline 2: 001–020 → snapshot → 021–032 incremental → snapshot.

Delta comparado:

```json
{
  "pipeline1_full": {
    "tables": 41, "columns": 488, "constraints_non_check": 89, "indexes": 180
  },
  "pipeline2_incremental": {
    "tables_after_020": 29,
    "tables_after_032": 41,
    "columns": 488,
    "constraints_non_check": 89,
    "indexes": 180
  },
  "delta_full_vs_incremental": {
    "tables_only_in_full": 0, "tables_only_in_incremental": 0,
    "columns_only_in_full": 0, "columns_only_in_incremental": 0,
    "constraints_only_in_full": 0, "constraints_only_in_incremental": 0,
    "indexes_only_in_full": 0, "indexes_only_in_incremental": 0
  },
  "equal": true
}
```

**Delta = cero**. Ambos pipelines convergen en el mismo schema final:
41 tablas, 488 columnas, 89 constraints no-CHECK, 180 indexes. Pipeline 2
pasa de 29 tablas tras 020 a 41 tras 032 (delta +12 tablas incremental).

## 6. Métricas finales schema público

| Métrica | Valor |
|--------|-------|
| Tablas BASE TABLE | 41 |
| Columnas | 488 |
| PRIMARY KEY constraints | 41 |
| FOREIGN KEY constraints | 46 |
| UNIQUE constraints/indexes | 66 |
| CHECK constraints | 483 |
| Índices totales | 180 |
| Triggers de integridad (coherencia) | 10 (geo x4 + catálogo x2 + stale x3 + sync x1) |
| Migraciones aplicadas | 29 (001–032, histórico sin 005–008) |

## 7. Pre-push gate (legacy 3734 + modern)

- **Modern (db package)**: `pnpm --filter @shimano/db typecheck` PASS;
  `pnpm --filter @shimano/db test` sin REQUIRE_PG (38 static passed, 29
  gated skipped); con REQUIRE_PG=1 ambas suites ejecutan en DB real.
- **Legacy 3734 tests**: fuera del scope de este worktree (requiere
  `npm install` legacy + firebase emulators + playwright). Los cambios de
  R18 Frente E son ADITIVOS y restringidos a `modern/packages/db/` (tests
  gated + scripts no-ejecución-default + report markdown). NO modifican
  código fuente legacy ni runtime. No se espera regresión legacy.

## 8. Cómo correr en CI

```bash
# Dependencies (una vez)
pnpm install

# PG embedded (background)
POSTGRES_PORT=5439 pnpm --filter @shimano/db run pg:start &

# Fresh DB (si no existe)
# (pg-local bootstrapea shimano_vendedores en primer boot; si no existe:
#  conectarse a postgres y CREATE DATABASE shimano_vendedores)

# Migrate
POSTGRES_PORT=5439 pnpm --filter @shimano/db run migrate

# Tests REAL (REQUIRE_PG=1)
REQUIRE_PG=1 POSTGRES_PORT=5439 \
  pnpm --filter @shimano/db exec vitest run __tests__/r17_frente_a_integration.test.ts
REQUIRE_PG=1 POSTGRES_PORT=5439 \
  pnpm --filter @shimano/db exec vitest run __tests__/r18_frente_e_pg_cert_integration.test.ts

# Backfill sintético (opcional, dev only)
POSTGRES_PORT=5439 pnpm --filter @shimano/db exec tsx scripts/backfill-synthetic-geo.ts
POSTGRES_PORT=5439 pnpm --filter @shimano/db exec tsx scripts/backfill-synthetic-target-altas.ts

# Pipeline verifier (crea pipeline1_full y pipeline2_incr)
POSTGRES_PORT=5439 pnpm --filter @shimano/db exec tsx scripts/pg-cert-migrate-pipelines.ts
```

**Recomendación CI**: nuevo job `db-pg-cert` dependiente de `pg-start`,
que:
1. Levanta PG embedded (service container o background step).
2. Corre `migrate`.
3. Corre `vitest` con `REQUIRE_PG=1` (dos suites en runs separados para
   aislar su `beforeAll` naive).
4. Corre `scripts/pg-cert-migrate-pipelines.ts` como verificación extra.

Ejecutar R17 y R18 Frente E en **procesos separados** (no misma suite)
porque el `beforeAll` de R17 (shipped PR #1537) aplica SQL crudo sin
tracking `_migrations`, y choca con migraciones ya aplicadas por el CLI
(`chk_pedido_lineas_qty_balance` no es IF NOT EXISTS). El fix de ese
beforeAll queda fuera de scope R18 Frente E (R17 shipped).

## 9. Restricciones R18 §5 cumplidas

- NO coincidencias geográficas ambiguas automáticamente (mapping explícito
  en ambos backfills).
- NO migración productiva (PG embedded en puerto 5439; cualquier Cloud SQL
  intacto).
- NO FK certificada solo por aparecer en SQL — todas las FK críticas
  probadas con INSERT contra dato inexistente.
- NO re-escritura de migraciones históricas (001–032 intactas; sólo se
  agregan tests + scripts).
- 3FN preservada con excepciones justificadas documentadas (target_altas
  TEXT[] preservado por auditoría; pedido_lineas.sku sin FK por decisión
  R17 §4 PR-021).
