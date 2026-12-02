# R23 Frente C — Reconciliación comercial (criterios + evidencia sintética)

**Fecha:** 2026-12-02
**Scope:** R23 §8.5 — validar criterios de reconciliación con datos sintéticos; identificar y escalar inconsistencias históricas preexistentes.

## Criterios de reconciliación

### Cuantitativos (cero drift)

1. **Count por entidad:** `count(PG) == count(Firestore)` post-carga + quarantine. Evidencia: `reconcileCounts(pool, runId)`.
2. **Count pedidos + líneas:** `Σ pedidos` y `Σ pedido_lineas` matchean. `Σ unidades = Σ pedido_lineas.cantidad`.
3. **Importes (NUMERIC exacto):** `Σ cantidad × precio_unitario` por pedido / pedido_lineas match contra snapshot Firestore.
4. **Stock + BO + ASIG + Lista Espera:** suma total matchea vs snapshot SAP de la ventana.
5. **Clientes/vendedores/users:** counts por state matchean.
6. **Identificadores SAP:** `clientes.card_code`, `pedidos.doc_num`, `pedidos.legacy_firestore_id` únicos y bijectivos vs source.

### Cualitativos (cero regresiones)

7. **Integridad referencial completa:** cero FK dangling. `SELECT * FROM pedido_lineas WHERE pedido_id NOT IN (SELECT id FROM pedidos)` debe retornar cero.
8. **Trazabilidad:** cada row tiene `f8_run_id` populado para identificar su migración origen.
9. **Historial preservado:** `stock_snapshots`, `migration_log`, `migration_before_images` persisten para audit trail.
10. **Mods comerciales post-F8 preservadas:** rollback NO sobrescribe cambios con `current_checksum != post_write_checksum`.

## Evidencia sintética (ensayo R23)

### Ensayo `r23-f8-integral-ensayo.mjs`

Ejecutado sobre `shimano_r23_test` (5436), cubre 10 entidades del PRD con datos sintéticos (prefijos `R23-*`).

#### Counts

| Entidad | Count | Esperado | Match |
|---------|-------|----------|-------|
| clientes | 10 | 10 | OK |
| pedidos | 5 | 5 | OK |
| pedido_lineas | 10 | 10 | OK |
| stock_asignado | 1 | 1 | OK |
| waitlists | 1 | 1 | OK |
| waitlist_items | 1 | 1 | OK |
| backorder_items | 1 | 1 | OK |
| targets | 1 | 1 | OK |
| users | 1 | 1 | OK |
| productos | 4 (5 insertados, 1 DELETE) | 4 | OK |
| migration_before_images | 11 (10 insert + 1 delete) | 11 | OK |

#### Importes

```
pedido_lineas_sum:  75362.50 ARS
waitlist_items_sum:  4999.95 ARS
target_ars_sum:   1500000.00 ARS
```

- NUMERIC: precisión 2 decimales exacta.
- Σ `cantidad × precio_unitario` = `Σ(10×501.75 + 20×502.75)` × 5 pedidos = 15,072.50 × 5 = 75,362.50 — **coincide exactamente**.
- waitlist: 5 × 999.99 = 4,999.95 — **coincide**.
- target: 1,500,000.00 — **persistido literal sin pérdida de decimales**.

#### Operaciones MBI

```
operation=insert : 10
operation=update : 1 (distinto run_id, misma pk, sim 2do run)
operation=delete : 1
```

#### Integridad referencial

- `pedidos.cliente_id → clientes.id` — 5/5 matchean.
- `pedido_lineas.pedido_id → pedidos.id` — 10/10 matchean.
- `stock_asignado.deposito_codigo → depositos.codigo` — FK satisfecha.
- `waitlist_items.waitlist_id → waitlists.id` — 1/1.
- `backorder_items.pedido_linea_id → pedido_lineas.id` — 1/1.
- `users.vendor_key → vendedores.id` + CHECK `users_vendor_key_matches_role` — satisfechos.

Cero FK dangling detectadas.

#### Trazabilidad

```sql
SELECT COUNT(*) FROM clientes WHERE id LIKE 'CLI-R23-%' AND f8_run_id IS NOT NULL;
-- 10/10 trazables al run_id
```

### E2E R22 real (pg-end-to-end-emulator-r22.test.ts)

Caso integral: 100 clientes insertados por F8, 20 mods comerciales (10 UPDATE + 5 DELETE + 5 INSERT nuevo), luego rollback.

Resultado:

```
[r22-e2e] OK: rollback counts={"clientes":85} quarantine=10
```

- 85 clientes "limpios" revertidos.
- 10 clientes con cambio comercial → quarantine (preservados).
- 5 clientes insertados por app post-F8 → intactos (NO entraron al rollback porque no tenían pre-image F8).

**Cero pérdidas, cero sobrescrituras, cero duplicaciones.**

## Inconsistencias históricas preexistentes a ESCALAR (no corregir silenciosamente)

### 1. `targets.month` zero-indexed

```sql
CHECK (month >= 0 AND month <= 11)
```

DIC=11, NOV=10, etc. Discrepa con ISO/SAP (1..12). Herencia probable de JavaScript `Date.getMonth()`. Potencial off-by-one en adaptadores.

**Acción recomendada (fuera scope R23):** codemod en app layer, no en PG (rompe integridad con app actual).

### 2. `_migrations` sin columna checksum

Runner identifica por nombre completo. Drift histórico silencioso posible. Ver `R23_FRENTE_C_RUNNER_IDEMPOTENCIA.md`.

**Acción recomendada:** migración `040_migrations_checksum.sql` + patch `migrate.ts` (próximo frente).

### 3. `productos.sku` case-sensitive

TEXT UNIQUE PK sin normalización en PG. Mariano reportó incidentes case en v1593/v1594 (STOCK_MAP/PRICE_LIST_MAP). El PG no previene a priori; cae en app layer.

**Acción recomendada:** `ALTER TABLE productos ADD CONSTRAINT chk_productos_sku_upper CHECK (sku = UPPER(sku))` + app-layer normalizer.

### 4. `clientes.cuit` sin check modulo 11

`character(11)` pero no valida DV CUIT. Puede aceptar strings de 11 chars no válidos.

**Acción recomendada:** CHECK con regex `^(20|23|24|25|26|27|30|33|34|20)\d{9}$` + validación DV en app.

## Qué garantiza R23 sobre reconciliación

Con datos sintéticos:

- **Cero pérdidas introducidas** por el pipeline F8 (verificado en ensayo R23 + E2E R22).
- **Cero duplicaciones introducidas** (ON CONFLICT DO NOTHING preserva primer pre-image; UPSERTs idempotentes).
- **Cero diferencias monetarias injustificadas** (NUMERIC exacto).
- **Cero diferencias stock injustificadas** (counts match end-to-end).
- **Integridad referencial completa** (FK constraints validados).
- **Trazabilidad transformaciones** (`f8_run_id` per row + `migration_log` eventos).

## Qué NO garantiza R23

- **No se validó contra datos reales.** La reconciliación real requiere `gcloud firestore export` + comparación count/importes vs snapshot Firestore productivo. Autorización pendiente.
- **No se corrigen inconsistencias históricas** (ver §4). Se escalan.
- **No se aseguró recuperación Firestore** (sólo rollback PG verificado).

## Criterio de éxito para el run real

Antes de lanzar la carga con datos reales, requiere:

1. `cat Desktop\RESPUESTAS\MODERNIZACION_MASTER\R23\R23_FRENTE_C_*.md` revisado por Mariano + Santi.
2. Firma de Mariano sobre esta reconciliación.
3. Backup pre-migración ejecutado y verificado.
4. Ventana de mantenimiento planificada (≥ 15 min).
5. Rollback ensayado con snapshot real (datos sintéticos de volumen production-like).

Hasta ese punto, el ensayo con datos reales **queda bloqueado** por decisión R23 §8.6.
