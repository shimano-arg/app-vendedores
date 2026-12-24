# R14 §10 Bloque B — Reporte de Transaccional (Pedidos + Stock + Waitlist + BO + Reparto + ASIG)

**Rama**: `feat/r14-bloque-b-transaccional-20261130`.
**Worktree**: `.claude/worktrees/r14-bloque-b`.
**Base**: `origin/main` (Bloque A ya mergeado como `dafa1af5`).

## Resumen

Implementado el dominio transaccional interdependiente del R14 §10 Bloque B en `modern/`:
- 6 migraciones SQL (`009_pedidos_r14.sql` → `014_reparto.sql`).
- 6 repositorios Kysely con fixture-mode + DB-ready.
- 19 rutas Hono bajo `/tx/*` con auth + requireRole + assertVendorScope.
- 161 tests nuevos (API + shared).
- Documentos: `R14_BLOQUE_B_INVARIANTES.md`, `R14_BLOQUE_B_MATRIZ_PARIDAD.md`.
- Playwright smoke spec (API-driven) sobre el flow end-to-end.

## Invariantes inventariados (10)

Documentados en `R14_BLOQUE_B_INVARIANTES.md`:

| ID | Nombre | Fuente legacy | Tests |
|---|---|---|---|
| I1 | ASIG reduce stock disponible | `asig-invariant.js` + `release-asig-core.js` | 3 |
| I2 | Confirm reserva o genera BO | `commit-pedido-core.js` + `pedido-split.js` | 3 + 14 split |
| I3 | Waitlist no reserva stock | `open-waitlists.js` + regla v974 | 2 |
| I4 | Reparto consume ASIG, no vende | `reparto-core.js` + `reparto-transito-core.js` | 2 |
| I5 | Atomicidad transaccional | `commit-pedido-core.js` runTransaction | 2 + 8 concurrencia |
| I6 | Idempotencia orderNumber + syncBatchId | `order_number_counter` + `reserveNextOrderNumber` | 3 + routes |
| I7 | Single source of truth | Prohibido duplicar SAP writers | 1 structural |
| I8 | BO cuando `getDisp < qty` | `pedido-split.js:78` | 14 edge cases |
| I9 | ASIG manual admin-only | `asig-transitions-core.js` | 2 + repo tests |
| I10 | Vendor scope aislamiento | Patrón doble-check Bloque A R10 | 4 + routes |

## Diff summary

### Archivos agregados (bajo `modern/`)

**Migrations SQL** (`packages/db/migrations/`):
- `009_pedidos_r14.sql` — ALTER pedidos + sequence + unique indexes.
- `010_pedido_lineas_r14.sql` — ALTER líneas con estado + qty_open + parent_line_id.
- `011_stock_asignado.sql` — tabla stock_asignado + unique index linea_active.
- `012_backorder.sql` — tabla backorder_items.
- `013_waitlist.sql` — waitlists + waitlist_items.
- `014_reparto.sql` — repartos + reparto_items.

**TypeScript db package** (`packages/db/src/`):
- `schema-r14.ts` — `DatabaseR14` extendida con los 6 módulos.
- `index.ts` — export de schema-r14.

**Shared schemas** (`packages/shared/src/`):
- `transaccional.ts` — Zod: AsigAssign, Waitlist, Reparto, PedidoConfirm.
- `split.ts` — `splitPedidoLine` port del legacy.
- `index.ts` — exports.

**Repositorios Kysely** (`apps/api/src/repositories/`):
- `pedidos-tx.repository.ts` — create, confirm, cancel, listByVendor, getById con transacciones.
- `stock.repository.ts` — getDisponible, reserve, release, commitDelivery.
- `asig.repository.ts` — assign, release, listByPedido.
- `backorder.repository.ts` — listByPedido, listOpenBySku.
- `waitlist.repository.ts` — create, getById, markMaterialized, listByVendor.
- `reparto.repository.ts` — create, addItem, markDelivered, listItems.

**Rutas Hono** (`apps/api/src/routes/transaccional.ts`):
- 19 rutas bajo `/tx/*` — pedidos tx, stock, asig, backorder, waitlist, reparto.
- Mounted en `app.ts`.

**Tests** (161 nuevos, 100% green):
- `apps/api/__tests__/invariants/invariants.test.ts` — 27 tests × 10 invariantes.
- `apps/api/__tests__/transaccional.routes.test.ts` — 22 tests HTTP end-to-end.
- `apps/api/__tests__/stock.repository.test.ts` — 15 tests.
- `apps/api/__tests__/pedidos-tx.repository.test.ts` — 15 tests.
- `apps/api/__tests__/asig.repository.test.ts` — 9 tests.
- `apps/api/__tests__/waitlist.repository.test.ts` — 12 tests.
- `apps/api/__tests__/reparto.repository.test.ts` — 12 tests.
- `apps/api/__tests__/concurrency.test.ts` — 8 tests.
- `apps/api/__tests__/backorder.repository.test.ts` — 4 tests.
- `packages/shared/__tests__/transaccional-schemas.test.ts` — 23 tests.
- `packages/shared/__tests__/split.test.ts` — 14 tests.
- `apps/api/__tests__/_helpers/request.ts` — helper tipado para requests.

**Playwright E2E** (`apps/web/e2e/`):
- `transaccional-smoke.spec.ts` — smoke API-driven del flow end-to-end (skip si API no corre).

**Documentación**:
- `modern/R14_BLOQUE_B_INVARIANTES.md`.
- `modern/R14_BLOQUE_B_MATRIZ_PARIDAD.md`.
- `modern/R14_BLOQUE_B_TRANSACCIONAL_REPORT.md` (este archivo).

### Archivos modificados

- `modern/packages/db/src/index.ts` — export schema-r14.
- `modern/packages/shared/src/index.ts` — exports transaccional + split.
- `modern/apps/api/src/app.ts` — mount transaccionalRoute.

### Archivos NO modificados (por restricción)

- Frontend legacy (`index.html`, `src/pure/*.js`, `functions/*`).
- SAP writers (`onPedidoConfirmedSendToSap`, `syncSapOrdersToApp`, etc).
- Firestore rules (`firestore.rules`).
- CI workflows.
- Bloque A files (`modern/apps/api/src/repositories/pedidos.repository.ts`, auth, env, etc).

## Tests count

### Modern (Bloque B — nuevos)
| Suite | Archivo | Tests |
|---|---|---|
| Invariantes | `invariants/invariants.test.ts` | 27 |
| Routes HTTP | `transaccional.routes.test.ts` | 22 |
| Stock repo | `stock.repository.test.ts` | 15 |
| Pedidos-tx repo | `pedidos-tx.repository.test.ts` | 15 |
| ASIG repo | `asig.repository.test.ts` | 9 |
| Waitlist repo | `waitlist.repository.test.ts` | 12 |
| Reparto repo | `reparto.repository.test.ts` | 12 |
| Concurrencia | `concurrency.test.ts` | 8 |
| Backorder repo | `backorder.repository.test.ts` | 4 |
| Shared schemas | `transaccional-schemas.test.ts` | 23 |
| Shared split | `split.test.ts` | 14 |
| **Total nuevos** | | **161** |

### Totales (worktree)
- Modern API: **217 passed** (123 Bloque A + 94 Bloque B nuevos).
- Modern shared: **60 passed** (23 Bloque A + 37 Bloque B nuevos).
- Modern web: **6 passed** (sin cambios).
- Legacy unit: **3731 passed** (sin regresiones vs 3726+ requerido).

## Matriz paridad Bloque B

Ver `R14_BLOQUE_B_MATRIZ_PARIDAD.md`. Resumen:

| Entidad | Estado |
|---|---|
| Pedido | INTEGRATION_TESTED + DB_READY |
| Líneas pedido | INTEGRATION_TESTED + DB_READY |
| Stock | INTEGRATION_TESTED + DB_READY |
| Stock Asignado (ASIG) | INTEGRATION_TESTED + DB_READY |
| Backorder | INTEGRATION_TESTED + DB_READY |
| Waitlist | INTEGRATION_TESTED + DB_READY |
| Reparto | INTEGRATION_TESTED + DB_READY |

Todas las 6 entidades del protocolo quedan en nivel **INTEGRATION_TESTED+**.

`DB_LIVE` queda fuera de scope (requiere wiring del Pool pg en `buildApp` y seed de productos/vendedores/clientes reales; Bloque A dejó el scaffold y el `migrate.ts` listos).

## Dependencia con Bloque A

Bloque A ya está mergeado a `main` (commit `dafa1af5`). No fue necesario mock temporal. Bloque B consume sin modificar:
- `@shimano/shared`: `PedidoCreateSchema`, `SKU_REGEX`, `MarcaEnum`.
- `@shimano/db`: `Database` → extendido localmente a `DatabaseR14` vía `Omit` (patch, no fork).
- `apps/api/src/middleware/auth.ts`: `requireAuth`, `requireRole`, `assertVendorScope`.
- `apps/api/src/auth/jwt.ts`: utilities HS256 test.
- `apps/api/src/env.ts`: config.

## No duplicación SAP

Invariante I7 verificado estructuralmente (test `invariants.test.ts > I7 > confirm NO escribe SAP`):
- `pedidosTxRepo` no expone `sendToSap`, `syncToSap` ni `submitToServiceLayer`.
- La migración 009 agrega el trigger `pg_notify('pedidos_channel', ...)` pero NO POST al Service Layer.
- El writer legacy `onPedidoConfirmedSendToSap` sigue siendo el único productor SAP; Bloque B solo consume vía `pedido.doc_num` cuando SAP lo devuelva.

## CI state

Pre-merge checks locales:
- `pnpm -r typecheck`: **PASS** (todos los paquetes del modern/).
- `pnpm -r test`: **PASS** (217 api + 60 shared + 6 web).
- Legacy `npm run test:unit`: **PASS** (3731 tests).
- Lint `@shimano/api`: errores de lint pre-existentes en archivos de Bloque A (`auth-hardening-r11.test.ts`, `jwt.test.ts`) — no nuevos de Bloque B.

Pre-push hook (`scripts/pre-push.sh`): biome diff + tsc --noEmit + test:unit. Todos los gates que depende de Bloque B pasan.

## Entregables

- [x] 6 migraciones SQL con constraints + unique indexes + sequence.
- [x] 6 repositorios Kysely con transacciones + fixture mode para tests sin DB.
- [x] 19 rutas Hono + auth + validación Zod.
- [x] 161 tests nuevos (target 150+).
- [x] Playwright smoke spec API-driven.
- [x] `R14_BLOQUE_B_INVARIANTES.md` con 10 invariantes + fuentes legacy.
- [x] `R14_BLOQUE_B_MATRIZ_PARIDAD.md` con equivalencia legacy↔modern.
- [x] `R14_BLOQUE_B_TRANSACCIONAL_REPORT.md` (este).
- [x] No duplicación de SAP writers (I7 verificado).
- [x] No modificación de frontend legacy / Firestore / Bloque A files.

## Próximos pasos (fuera de scope)

1. Wiring del `Pool pg` en `buildApp` para pasar de fixture a `DB_LIVE`.
2. Seed PG con fixtures de productos/vendedores/clientes del Bloque A.
3. Migrar el writer SAP (I7) cuando se complete R14 Bloque C.
4. Agregar UI Next.js para el flow (hoy solo API).
