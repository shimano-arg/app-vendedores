# R23 Frente C — Esquema PG actual (dump + validación)

**Fecha:** 2026-12-02
**PG:** 16.16 UTF8 locale=C (embedded disposable 5436)
**DB:** `shimano_r23_test` — creada fresca para R23, migraciones 001–038 aplicadas desde cero.

## Totales

| Métrica | Valor |
|---------|-------|
| Tablas base | 43 (incluye `_migrations`) |
| Vistas | 2 (`v_planner_pedidos`, `target_altas_legacy`) |
| PKs + FKs + UQs | 91 constraints |
| CHECK constraints | ~90 |
| Triggers (no-internal) | 56 |
| Índices | ~130 |

## Tablas (43)

```
_migrations, backorder_items, client_buyer_stats, client_buyer_stats_top_categoria,
client_buyer_stats_top_sku, client_buyer_stats_window, clientes, depositos,
factura_referencias, familias, forecast_config, forecast_point, forecast_run,
forecast_subfamilia_output, localidades, migration_before_images, migration_log,
migration_quarantine, notifications, pedido_lineas, pedidos, permissions,
planner_positions, productos, provincias, ref_healing_quarantine, reparto_items,
repartos, sap_outbox, stock_asignado, stock_snapshots, subfamilias, sync_runs,
target_altas, target_altas_items, targets, tasks, users, vendedores,
visit_photos, visits, waitlist_items, waitlists
```

## Vistas

- `v_planner_pedidos` (R15–R20 Kanban) — 18 columnas.
- `target_altas_legacy` — compat de `target_altas` previo a R17.

## Validación de tipos

### Dinero (NUMERIC obligatorio — R23 §7.3)

Todas las columnas monetarias usan `NUMERIC`:

| Tabla | Columna | Tipo |
|-------|---------|------|
| pedido_lineas | precio_unitario | numeric |
| productos | precio_lista | numeric |
| waitlist_items | precio_unitario | numeric |
| targets | target_ars, target_reel, target_canas, target_lineas | numeric |
| client_buyer_stats_window | monto_bruto, monto_total, monto_promedio, notas_credito_ars | numeric |

**Cero columnas monetarias en `double precision`/`real`**. `double precision` sólo se usa para GPS (lat/lon/accuracy) y `planner_positions.position_index` — todos apropiados.

### Tiempos (TIMESTAMPTZ — R23 §7.3)

Toda columna temporal con semántica temporal es `timestamp with time zone`:

- `created_at`, `updated_at`, `source_updated_at`, `synced_at`, `applied_at`, `assigned_at`, `released_at`, `confirmed_at`, `materialized_at`, `sent_at`, `read_at`, `last_login_at`, `fecha_salida`, `emitted_at`, `queued_at`, etc.

**Cero columnas `timestamp without time zone`** en campos de negocio.

### Identificadores externos

- `legacy_firestore_id TEXT` (pedidos, pedido_lineas, notifications, …)
- `doc_num INTEGER` (pedidos SAP)
- `order_number BIGINT` (pedidos)
- `fifo_index BIGINT` (pedido_lineas R20 FIFO)
- `card_code TEXT` (clientes SAP CardCode)
- `uid TEXT` (users — Firebase UID)
- `codigo TEXT` (depositos — '11', '12')

Identificadores internos: `UUID` con `gen_random_uuid()` default.

### Precisión numérica para %

`client_buyer_stats_top_*` tiene `pct_monto NUMERIC CHECK (>=0 AND <=100)`. Precisión completa.

## Integridad referencial (91 constraints)

### Pedidos (core comercial)

```
pedidos.cliente_id → clientes.id
pedidos.vendedor_id → vendedores.id
pedido_lineas.pedido_id → pedidos.id (ON DELETE CASCADE implícito en runner)
pedido_lineas.deposito_codigo → depositos.codigo
pedido_lineas.parent_line_id → pedido_lineas.id (split BO→ASIG R20)
```

### Stock y reparto

```
stock_asignado.pedido_id → pedidos.id
stock_asignado.pedido_linea_id → pedido_lineas.id
stock_asignado.deposito_codigo → depositos.codigo
reparto_items.reparto_id → repartos.id
reparto_items.stock_asignado_id → stock_asignado.id
reparto_items.deposito_codigo → depositos.codigo
```

### Waitlist / Backorder

```
waitlists.cliente_id → clientes.id
waitlists.vendedor_id → vendedores.id
waitlists.materialized_pedido_id → pedidos.id (promoción waitlist→pedido)
waitlist_items.waitlist_id → waitlists.id
backorder_items.pedido_id → pedidos.id
backorder_items.pedido_linea_id → pedido_lineas.id
```

### Geo

```
clientes.provincia_codigo → provincias.codigo (ISO AR-X)
clientes.localidad_id → localidades.id
localidades.provincia_codigo → provincias.codigo
```

### Catálogo

```
productos.familia_codigo → familias.codigo
productos.subfamilia_slug → subfamilias.slug
subfamilias.familia_codigo → familias.codigo
```

### Users

```
users.vendor_key → vendedores.id (FK validada + CHECK: 'vde'/'vendedor' ⇒ NOT NULL)
```

## UNIQUE constraints clave

- `uq_clientes_card_code` — card_code SAP único
- `uq_pedidos_order_number` — número interno ORDEN
- `uq_pedidos_doc_num` — número SAP DocEntry
- `uq_pedidos_legacy_id` — Firestore doc ID
- `uq_pedidos_sync_batch_id` — batch sync SAP
- `uq_pedido_lineas_legacy_id` — Firestore line ID
- `uq_mbi_run_table_pk` — (run_id, table_name, pk_json::text) — **append-only writer F8** (ON CONFLICT DO NOTHING preserva PRIMER pre-image R22 §6)
- `uq_backorder_linea_open` — una sola BO abierta por línea
- `uq_buyer_top_sku_card_window_sku` — top-N stats
- `uq_localidades_prov_nombre` — nombre único por provincia
- `uq_notifications_idempotency` — dedup por idempotency_key
- `uq_notifications_legacy` — Firestore mapping
- `uq_forecast_run_current` — un forecast activo por combinación
- `uq_planner_positions_user_pedido` — una posición Kanban por usuario+pedido

## CHECK constraints relevantes

### R22 Frente B — `migration_before_images`

```
mbi_r22_operation_check:
  CHECK (operation IN ('insert', 'update', 'delete'))

mbi_r22_operation_coherence:
  CHECK (
    (pre_write_row_json IS NULL AND post_write_checksum IS NULL)        -- legacy pre-R22
    OR (operation = 'insert' AND pre_write_row_json IS NULL)              -- insert: pre null
    OR (operation = 'update' AND pre_write_row_json IS NOT NULL)          -- update: pre not null
    OR (operation = 'delete' AND pre_write_row_json IS NOT NULL
        AND post_write_checksum IS NULL)                                  -- delete: post null
  )

migration_before_images_post_write_checksum_check:
  CHECK (post_write_checksum IS NULL OR char_length(post_write_checksum) = 64)
```

### Dinero sin negativos

```
pedido_lineas_precio_unitario_check: CHECK (precio_unitario >= 0)
productos_precio_lista_check:        CHECK (precio_lista >= 0)
waitlist_items_precio_unitario_check:CHECK (precio_unitario >= 0)
targets_target_ars_check:             CHECK (target_ars >= 0)
client_buyer_stats_window_notas_credito_ars_check: CHECK (notas_credito_ars <= 0)   -- NC negativas por convención
```

### Enumeraciones

```
pedidos state:  ('pending','confirmed','backorder','asig','invoiced','cancelled','recycled')
pedido_lineas estado: ('pending','confirmed','backorder','asig','invoiced','cancelled','recycled')
pedido_lineas origen: ('app','sap','asig')
users role:     ('admin','vendedor','reader','vde')
vendedores source_system: ('sap','firestore','app','manual','bq')
vendedores sync_status:   ('unknown','pending','ok','stale','error','disabled')
```

### Balance quantities (R20 FIFO)

```
chk_pedido_lineas_qty_balance:
  CHECK ((qty_open + qty_invoiced + qty_cancelled + qty_recycled) <= cantidad)
```

### Oddity detectada (NO corregir — escalada)

**`targets.month` es ZERO-INDEXED**:

```
targets_month_check: CHECK (month >= 0 AND month <= 11)
```

DIC = 11, no 12. Discrepa con el estándar ISO/SAP. Likely herencia de JavaScript `Date.getMonth()`. **Se documenta como inconsistencia histórica preexistente** (R23 §8.5). No se corrige en R23 — la UI debe mapear 1..12 ↔ 0..11 en el adaptador.

## Triggers (56 no-internal)

Patrones identificados:

- `trg_<tbl>_updated_at` — mantiene `updated_at = NOW()` en UPDATE. 25 tablas.
- `trg_<tbl>_reject_old` — rechaza UPDATE con `source_updated_at < existing` (sync anti-regresión). 10 tablas.
- `trg_<tbl>_prevent_stale` — rechaza escrituras basadas en lectura vieja.
- `trg_<tbl>_geo_coherence` — enforces `(provincia_codigo, localidad_id)` consistency en clientes/repartos/visits.
- `trg_<tbl>_notify` — `pg_notify()` para listeners realtime (pedidos, notifications, sap_outbox).
- `trg_visit_photos_cap` — cap de fotos por visita.
- `trg_target_altas_no_duplicates` — rechaza alta_ids duplicados.
- `trg_productos_catalogo_coherence` — enforces familia_codigo + subfamilia_slug coherentes.

## Normalización

### Correcta

- Catálogo normalizado: `familias ← subfamilias ← productos`.
- Geo normalizado: `provincias ← localidades ← clientes/repartos/visits`.
- Comercial normalizado: `clientes/vendedores/productos ← pedidos ← pedido_lineas`.

### Snapshot histórico preservado

- `stock_snapshots` — punto-en-el-tiempo del stock (NO reemplaza stock_asignado actual).
- `client_buyer_stats_*` — agregados por ventana (NO desnormaliza ventas).
- `sap_outbox` — log de eventos SAP (eventual consistency).
- `migration_before_images` — pre-write R22 para rollback.

### JSONB justificado

- `pedidos.notas` — texto libre.
- `notifications.payload JSONB` — contenido variable.
- `forecast_config.value_numeric/boolean/text` + `forecast_point.*` — hiperparámetros variables.
- `migration_before_images.before_state / pre_write_row_json JSONB` — snapshot JSON opaco.
- `migration_quarantine.payload JSONB` — rows cuarentenadas con shape variable.

**No se trasladó Firestore JSONB a tablas relacionales en 1:1** — sólo cuando lo justifica el modelo. 

## Riesgos / limitaciones detectadas (preexistentes — escalar)

1. **`targets.month` zero-indexed** (CHECK `0..11`). Potencial fuente de off-by-one.
2. **`_migrations` sin checksum** (ver R23_FRENTE_C_SQL_INVENTARIO_RECONCILIADO.md §Runner behavior).
3. **Sin FK de `users.uid` a Firebase Auth** (natural — Auth no está en PG).
4. **`productos.sku` TEXT UNIQUE PK** — case-sensitive; Mariano ya tuvo incidentes v1593/v1594 por case. Tests R22 ya cubren uppercase normalization en memoria; schema no fuerza case.

## Veredicto

Esquema **razonablemente normalizado**, **tipos adecuados**, **integridad referencial completa**, **constraints de dominio presentes**. Preserva snapshots históricos y JSONB cuando corresponde. Las 2 oddities (month zero-indexed, _migrations sin checksum) son preexistentes y **se escalan** — no se corrigen silenciosamente en R23.
