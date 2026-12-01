# R17 Frente A — PostgreSQL correcciones (migrations 021-029)

Rama: `feat/r17-frente-a-pg-correcciones-20261201`
Baseline: `origin/main@8da0099d`

## Resumen

Implementa las migraciones **021-029** agrupadas en tres commits atómicos, con
las correcciones R17 §4 aplicadas respecto al plan R16 §12 original. Todas las
migraciones son idempotentes (`IF NOT EXISTS`, `ON CONFLICT DO NOTHING`,
`DROP TRIGGER IF EXISTS`).

## Correcciones R17 §4 aplicadas

| # | Corrección R17 §4 | Dónde se aplica |
|---|---|---|
| 1 | `pedidos.id` es **UUID** (no INT) | `024_facturas_nc_referencia.sql`: `pedido_id UUID REFERENCES pedidos(id)` |
| 2 | `clientes.card_code` NO es PK; referencias vía `clientes.id TEXT PK` | `025_target_altas_normalize.sql`: `cliente_id TEXT REFERENCES clientes(id)` |
| 3 | Column header es `pedidos.state` (no `estado`) | `029_indexes_v_planner.sql`: `ON pedidos(state, vendedor_id)` |
| 4 | Column línea real es `pedido_lineas.estado` (ya existente) | `029_indexes_v_planner.sql`: índice `idx_pedido_lineas_pedido_id_estado` renombrado |
| 5 | SAP + BQ son SSOT de facturas / NC | `024_facturas_nc_referencia.sql`: solo referencia PK (doc_type, doc_num, series) sin monto/líneas/iva |
| 6 | NO fuzzy automático en backfill geo | `021_geo_catalogo.sql`: columnas FK quedan NULL; sin UPDATE... SET provincia_codigo = ... |
| 7 | `sync_status` default `'unknown'` (NUNCA `'ok'`) | `026_sync_fields.sql`: 3 CHECK + comentarios |
| 8 | `synced_at` NULL (NO `NOW()`) | `026_sync_fields.sql`: columnas sin DEFAULT NOW() |
| 9 | Preservar regla crítica **dep 11 vs dep 12 tránsito Pablo** | `023_depositos.sql`: seed + comentarios; NO alteración del flujo getStockBreakdown |
| 10 | Preservar códigos SAP / contratos analíticos | Todos: `ALTER ... ADD COLUMN IF NOT EXISTS` (nunca DROP) |

## Migraciones creadas

### Commit 1 — Geografía + Catálogo + Depósitos

- **021_geo_catalogo.sql** (191 líneas)
  - Tablas `provincias(codigo PK, nombre, iso_3166_2 UNIQUE parcial, pais_iso)` y `localidades(id SERIAL PK, provincia_codigo FK, nombre, UNIQUE(prov, nombre))`.
  - ALTER `clientes`, `visits`, `repartos`: `ADD COLUMN provincia_codigo TEXT FK` + `localidad_id INT FK`. Columnas TEXT libres (`provincia`, `localidad`) preservadas.
  - Trigger `assert_geo_coherence()` enforza que `localidad.provincia_codigo === tabla.provincia_codigo` cuando ambos están presentes (auto-deriva si uno es NULL).
  - Seed: 24 provincias AR (ISO 3166-2) + 50 localidades CABA/BA/Córdoba/Santa Fe. SIN match a registros existentes.
- **022_catalogo_jerarquia.sql** (143 líneas)
  - Tablas `familias(codigo PK, nombre, marca enum SHIMANO/PESCA/BIKE/OTROS)` y `subfamilias(slug PK regex-constrained, familia_codigo FK)`.
  - ALTER `productos`: `ADD familia_codigo + subfamilia_slug`. `productos.familia/subfamilia` TEXT libres preservadas.
  - Trigger `assert_catalogo_coherence()` análogo al geo.
  - Seed derivado de `productos.familia` y `forecast_subfamilia_output.subfamilia_slug`; marca inicial `OTROS` (pendiente reclasificación comercial).
- **023_depositos.sql** (93 líneas)
  - Tabla `depositos(codigo PK, tipo enum fisico/transito/virtual, provincia_codigo FK)`.
  - Seed `'11'` físico + `'12'` tránsito (con comentario preservando regla Pablo 6-7d).
  - ALTER `pedido_lineas` (`deposito_codigo` nuevo), `stock_asignado` (FK paralela, backfill solo si TEXT libre coincide con un código válido), `reparto_items`.

### Commit 2 — Facturas referencia + target_altas normalize

- **024_facturas_nc_referencia.sql** (84 líneas)
  - Tabla `factura_referencias (doc_type, doc_num, series PK, pedido_id UUID FK, emitted_at, source, references_doc_*)`.
  - **NO duplica histórico** (SSOT en SAP+BQ). Sin monto, líneas, iva.
- **025_target_altas_normalize.sql** (71 líneas)
  - Tabla `target_altas_items (vendedor_id, year, month, cliente_id FK clientes.id, PK compuesta)`.
  - Migración desde `target_altas.alta_ids TEXT[]`: solo entradas que matchean exactamente contra `clientes.id` (sin fuzzy). `target_altas.alta_ids` se preserva.
  - `VIEW target_altas_legacy` devuelve shape `{vendedor_id, year, month, alta_ids[]}` para compatibilidad.

### Commit 3 — Sync fields + UQ buyer + updated_at + indexes

- **026_sync_fields.sql** (158 líneas)
  - ALTER `clientes/productos/vendedores`: agrega `source_system`, `source_updated_at`, `synced_at`, `sync_status` (default `unknown`, CHECK 6 estados), `checksum`.
  - Tabla `sync_runs` con `delta_mode`, status enum, rows_* counters.
  - Función `prevent_stale_sync_overwrite()`: trigger BEFORE UPDATE que retorna OLD si `new.source_updated_at < existing` (idempotencia silenciosa).
- **027_buyer_uq.sql** (33 líneas)
  - Cleanup defensivo: conserva fila con `rank_pos` mínimo si hay duplicados por `(card_code, window_months, sku)`.
  - `UNIQUE INDEX uq_buyer_top_sku_card_window_sku` ADICIONAL a la PK existente (rankings intactos).
- **028_updated_at_backfill.sql** (64 líneas)
  - Agrega columna `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()` + trigger `set_updated_at` a: `pedido_lineas`, `stock_asignado`, `backorder_items`, `waitlist_items`, `reparto_items`.
  - Confirmado NO en append-only (`stock_reservations`, `_migrations`, `forecast_point`).
- **029_indexes_v_planner.sql** (57 líneas)
  - `idx_pedidos_state_vendedor` sobre `(state, vendedor_id, created_at DESC) WHERE state IN ('pending','confirmed','backorder')`.
  - `idx_pedido_lineas_pedido_id_estado` sobre `(pedido_id, estado)`.
  - `idx_pedido_lineas_invoiced_open` parcial para el predicado del Planner (facturar).

## schema.ts cambios

- `VendedorTable`, `ClienteTable`, `ProductoTable`: agregan `source_system`, `source_updated_at`, `synced_at`, `sync_status`, `checksum`.
- `ClienteTable`, `VisitTable`: agregan `provincia_codigo`, `localidad_id`.
- `ProductoTable`: agrega `familia_codigo`, `subfamilia_slug`.
- `PedidoLineaTable`: agrega `deposito_codigo`, `updated_at`.
- Nuevas interfaces: `ProvinciaTable`, `LocalidadTable`, `FamiliaTable`, `SubfamiliaTable`, `DepositoTable`, `FacturaReferenciaTable`, `TargetAltasItemTable`, `SyncRunTable`.
- `Database` agrega las 8 tablas nuevas.

## Tests

- `__tests__/r17_frente_a_migrations_static.test.ts` — **~40 asserts** sobre el texto SQL (sin PG vivo). Verifica correcciones R17 §4 en el schema físico.
- `__tests__/r17_frente_a_integration.test.ts` — Integration PG real (gated por `REQUIRE_PG=1`): idempotencia, triggers, PKs/UNIQUEs, VIEW legacy shape.

## Blockers / Notas

- **El worktree no tiene `node_modules` instalados**. El typecheck + unit tests se ejecutan por el CI legacy (pre-push gate `scripts/pre-push.sh`). La suite integration debe correrse manualmente con `pnpm --filter @shimano/db run pg:start` en otra terminal + `REQUIRE_PG=1 pnpm --filter @shimano/db test`.
- **No ejecutado contra PG productivo** (R17 §4 constraint). Solo datasets sintéticos con vendedor/cliente `V-R17-TEST` / `CLI-R17-TEST`.
- **Backfill geo manual**: `clientes.provincia_codigo` y `localidad_id` quedan NULL. R17 §4 prohibe fuzzy automático; se requiere batch con revisión humana.
- **Backfill target_altas_items parcial**: solo migra entradas con match exacto `clientes.id`. Resto queda en `target_altas.alta_ids` para auditoría.
- **Subfamilia marca=OTROS**: 022 inicializa familias/subfamilias sin inferir Pesca/Bike. Reclasificación comercial pendiente (publisher-side).

## Verificación recomendada (humano)

1. `pnpm --filter @shimano/db install` (cuando se levante el worktree).
2. `pnpm --filter @shimano/db run pg:start` en terminal 1.
3. Terminal 2: `pnpm --filter @shimano/db run migrate` (aplica 001-029 en orden).
4. `REQUIRE_PG=1 pnpm --filter @shimano/db test`.
5. `EXPLAIN ANALYZE` sobre `v_planner_pedidos` con fixtures representativos para
   confirmar que los nuevos índices se usan.
