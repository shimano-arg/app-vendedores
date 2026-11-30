# R14 §10 Bloque B — Matriz de paridad (transaccional)

Equivalencia conceptual entre el legacy (Firestore + Cloud Functions + SAP SL + `src/pure/*`) y el modern (`modern/apps/api` sobre Postgres 16 + Hono). Este documento contribuye a §11 del R14.

Estado de cada entidad:
- `SCAFFOLD`: tipos + repos existen; sin wiring a DB real.
- `UNIT_TESTED`: repos con fixture + tests unit.
- `INTEGRATION_TESTED`: rutas HTTP + tests end-to-end sobre `app.request`.
- `DB_READY`: esquema SQL creado, repos preparados para `Kysely<DatabaseR14>` (migrations 009-014).
- `DB_LIVE`: con conexión Postgres real + migraciones aplicadas (fuera de scope Bloque B, requiere wiring en `buildApp`).

| Entidad | Legacy | Modern — módulo | Migración | Repo | Rutas | Estado |
|---|---|---|---|---|---|---|
| **Pedido** | `functions/core/commit-pedido-core.js`, `src/pure/pedido-split.js`, `pedidos` Firestore collection | `apps/api/src/repositories/pedidos-tx.repository.ts` | `009_pedidos_r14.sql` (ALTER + sequence + unique indexes) | create / confirm / cancel / getById / listByVendor / findBySyncBatch | `POST/GET/DELETE /tx/pedidos/*` | **INTEGRATION_TESTED + DB_READY** |
| **Líneas de pedido** | `pedidos.lines[]` embebidas en Firestore, `src/pure/pedido-split.js` | `pedido_lineas` (tabla hija extendida) | `010_pedido_lineas_r14.sql` (ALTER + estado + qty_open + parent_line_id) | Insert/update via pedidos-tx | — (vive bajo pedidos) | **INTEGRATION_TESTED + DB_READY** |
| **Stock snapshot** | `stock_snapshots` sub-collection + `getStockRealmenteDisponible`/`getDisp` | `apps/api/src/repositories/stock.repository.ts` | `001_init.sql` (ya en Bloque A) | getDisponible / reserve / release / commitDelivery | `GET /tx/stock/:sku` | **INTEGRATION_TESTED + DB_READY** |
| **Stock Asignado (ASIG)** | `functions/core/asig-transitions-core.js`, `functions/core/asig-invariant.js`, estado `'ASIG'` por línea | `apps/api/src/repositories/asig.repository.ts` | `011_stock_asignado.sql` | assign / release / listByPedido / getById | `POST /tx/asig/assign`, `POST /tx/asig/release`, `GET /tx/asig/pedido/:id` | **INTEGRATION_TESTED + DB_READY** |
| **Backorder** | `functions/core/release-asig-core.js`, split `state='BO'` legacy | `apps/api/src/repositories/backorder.repository.ts` | `012_backorder.sql` | listByPedido / listOpenBySku (inserts desde pedidos-tx.confirm) | `GET /tx/backorder/pedido/:id`, `GET /tx/backorder/sku/:sku` | **INTEGRATION_TESTED + DB_READY** |
| **Waitlist** | `functions/core/open-waitlists.js`, `functions/core/waitlist-ttl-core.js`, `functions/core/unify-waitlists-core.js`, `revisionWaitlist` Firestore | `apps/api/src/repositories/waitlist.repository.ts` | `013_waitlist.sql` (headers + items) | create / getById / listByVendor / markMaterialized | `POST/GET /tx/waitlists`, `POST /tx/waitlists/materialize` | **INTEGRATION_TESTED + DB_READY** |
| **Reparto** | `functions/core/reparto-core.js`, `functions/core/reparto-transito-core.js` | `apps/api/src/repositories/reparto.repository.ts` | `014_reparto.sql` (headers + items) | create / addItem / markDelivered / getById / listItems | `POST/GET /tx/repartos`, `POST /tx/repartos/items`, `POST /tx/repartos/items/mark-delivered` | **INTEGRATION_TESTED + DB_READY** |

## Entidades fuera de scope Bloque B

- **SAP sync** (`onPedidoConfirmedSendToSap`, `syncSapOrdersToApp`, `syncSapInvoicesToApp`): permanece en legacy. Bloque B emite `NOTIFY pedidos_channel` desde el trigger de la tabla `pedidos` (añadido por Bloque A) pero NO ejecuta el POST al Service Layer. Invariante I7.
- **Invoicing**: `pedido.state='invoiced'` solo se setea cuando el writer SAP legacy asigna `doc_num`. Bloque B lo lee, no lo cambia.
- **Order Number counter** (sequence `pedidos_order_number_seq`): nueva implementación PG-nativa. Legacy usa `runTransaction` en Firestore.

## Piezas interdependientes modeladas

El protocolo pidió explícitamente tratar estas 6 como un dominio interdependiente. La interdependencia está codificada en:

1. **Pedido → Stock**: `confirm()` reserva stock vía `stockRepo.reserve()` dentro de la misma transacción PG (I5).
2. **Pedido → Backorder**: cuando `getDisp < qty`, el split crea una línea hija con `estado='backorder'` y un `backorder_item` relacionado (I2, I8).
3. **Pedido → ASIG**: `asig.assign()` cambia `pedido_lineas.estado` a `asig` y toma del libre (I9).
4. **Waitlist → Pedido**: `POST /tx/waitlists/materialize` crea un pedido con `source='waitlist'` y marca el waitlist (I3).
5. **ASIG → Reparto**: `repartoRepo.addItem` solo acepta `stock_asignado_id` existentes; `markDelivered` decrementa `qty_entregada` del ASIG + commit stock (I4).
6. **Cancel pedido → Stock + Backorder**: libera reservas + resuelve BO abiertas.

## Tests que validan cada invariante

| Invariante | Tests |
|---|---|
| I1 ASIG reduce libre | `invariants.test.ts` → 3 casos |
| I2 Confirm split | `invariants.test.ts` → 3 + `split.test.ts` → 14 |
| I3 Waitlist no reserva | `invariants.test.ts` → 2 |
| I4 Reparto no vende | `invariants.test.ts` → 2 |
| I5 Atomicidad | `invariants.test.ts` → 2 + `concurrency.test.ts` → 8 |
| I6 Idempotencia | `invariants.test.ts` → 3 + route tests |
| I7 Single source | `invariants.test.ts` → 1 (structural) |
| I8 Edge split | `split.test.ts` → 14 |
| I9 ASIG manual | `invariants.test.ts` → 2 + repo tests |
| I10 Vendor scope | `invariants.test.ts` → 4 + route tests |

## Métrica de progreso vs legacy

| Métrica | Legacy | Modern Bloque B |
|---|---|---|
| Entidades transaccionales | 6 | 6 (100%) |
| Rutas HTTP expuestas | ~40 Firestore + ~15 callables | 19 rutas `/tx/*` |
| Tests nuevos | — | **161 tests** nuevos |
| Tests totales modern (api) | 123 (Bloque A) | **217** (+94 Bloque B) |
| Tests totales modern (shared) | 23 | **60** (+37 Bloque B) |

## Dependencia con Bloque A

Bloque B consume de Bloque A (sin modificar):
- `@shimano/shared` schemas base: `PedidoCreateSchema`, `SKU_REGEX`, `MarcaEnum`.
- `@shimano/db` `Database` → extendido localmente a `DatabaseR14` (migra 009-010 agregan columnas; 011-014 crean tablas).
- `apps/api/src/middleware/auth.ts` → `requireAuth`, `requireRole`, `assertVendorScope`, `AuthVariables`.
- `apps/api/src/auth/jwt.ts` → `verifyTestJwt`, `signTestJwt`.
- `apps/api/src/env.ts`.

Mock temporal NO necesario: Bloque A ya está mergeado a `main`.
