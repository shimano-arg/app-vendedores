# R17 Frente C — Paridad reglas comerciales legacy -> modern

Fecha: 2026-12-01. Baseline `origin/main@8da0099d`.
Rama: `feat/r17-frente-c-reglas-comerciales-20261201`.

## Alcance

Validar paridad funcional estricta entre reglas comerciales en legacy (`index.html` + `functions/` + `src/domains/*`) y modern (`modern/apps/api/src/*`). Agregar tests de COMPORTAMIENTO (no solo presencia de metodos) para las reglas que viven en modern. Documentar como PARTIAL las reglas ausentes en modern — se difiere portacion a decision de scope.

**No se portan reglas nuevas en este frente.** Solo tests.

## Resumen ejecutivo

- Legacy: 3734 tests PASS (gate pre-push).
- Modern: 509 -> **545 tests PASS** (+ 36 tests nuevos de comportamiento).
- Archivos nuevos:
  - `modern/apps/api/__tests__/behavior/state-machine.behavior.test.ts` — 14 tests
  - `modern/apps/api/__tests__/behavior/idempotency.behavior.test.ts` — 9 tests
  - `modern/apps/api/__tests__/behavior/authz-tx.behavior.test.ts` — 13 tests
- No se modifican archivos de produccion (reglas, schema, routes, repositorios).
- No se modifica `functions/`, `firestore.rules`, ni frecuencias SAP.

## Matriz 21 x (origen legacy | estado modern | tests agregados | gaps)

| # | Regla R17 §7 | Origen legacy (archivo:linea) | Estado modern | Tests comportamiento | Gaps |
|---|---|---|---|---|---|
| 1 | State machine pedidos | `index.html:18449,19228,23143,27757,38600`, `functions/core/commit-pedido-core.js`, `functions/core/planner-stage-change-core.js:219` | **IMPL** — `pedidos-tx.repository.ts:91` `ALLOWED_TRANSITIONS` + tests repo | state-machine.behavior.test.ts (6) | Ninguno sobre /tx. Terminal states `invoiced`, `cancelled` validados. |
| 2 | orderNumber atomico | `index.html:21043-21060` `reserveNextOrderNumber` via Firestore runTransaction (counters/orderNumber) | **IMPL** — `pedidos-tx.repository.ts:375` PG `nextval('pedidos_order_number_seq')` + idempotencia UPDATE..WHERE order_number IS NULL | state-machine.behavior.test.ts (3) monotonico/unico/idempotente | Fixture usa contador in-memory; DB-mode usa sequence. |
| 3 | Auto-confirm pending > 10 min | `functions/index.js:57-2810` `autoConfirmPendingPedidosCF` (onSchedule) + `core/auto-confirm-pending-core.js` + kill switch `app_config/auto_confirm.enabled` | **AUSENTE** en modern (Hono es request/response; scheduler es Cloud Scheduler) | — | **PARTIAL**: scheduler no portado. Legacy sigue siendo single source. Portar a Cloud Scheduler + endpoint `/admin/auto-confirm/tick` fuera de scope. |
| 4 | Integracion SAP (`onPedidoConfirmedSendToSap`, `syncSapOrdersToApp`, `syncSapInvoicesToApp`) | `functions/index.js` + `src/domains/sap-service-layer.js`, `sap-auto-send-listener.js` | **OUT_OF_SCOPE** (preservado en legacy, R14 §I7 invariante). Modern NO escribe SAP. | — | **PARTIAL by design**. Ver R14 I7. |
| 5 | Absorcion backorder | `src/pure/pedido-split.js` `splitPedidoLine`; `functions/core/release-asig-core.js` | **IMPL** — reutilizado `splitPedidoLine` en modern `pedidos-tx.repository.ts:327`; BO registrado en `backorder` tabla + repo | state-machine.behavior.test.ts (1 — BO entry registrado) | — |
| 6 | Split BO vigente | `src/pure/pedido-split.js`, test `tests/unit/pedido-split.test.js` | **IMPL** — compartido via `@shimano/shared` | state-machine.behavior.test.ts (3 — disp>=qty, disp<qty, disp=0) | Edge-cases: `invariants.test.ts` ya cubre 14 casos existentes. |
| 7 | TTL Lista de Espera (7d) | `functions/index.js:169` + `functions/core/waitlist-ttl-core.js` `expireStockAsignadoWaitlists`; `index.html:18650` display | **PARCIAL** — `waitlist.repository.ts` tiene schema + CRUD; **NO hay scheduler de expiracion**. | — | **PARTIAL**: falta Cloud Scheduler + endpoint admin para `expireWaitlists()`. Portar fuera de scope. |
| 8 | FIFO virtual ASIG | `backend-new/db/schema/0001_initial.sql:245` (FIFO §40.3 por `asig_at` ASC); `backend-new/db/tests/fifo-asig.test.js` | **PARCIAL** — `asig.repository.ts` lista por `assigned_at` pero no implementa promocion automatica BO -> ASIG via FIFO. | — | **PARTIAL**: trigger/job FIFO no portado. Legacy sigue single source. |
| 9 | ASIG transitions + ref-healing | `src/pure/asig-ref-healing.js` + mirror `functions/core/asig-ref-healing.js`; `functions/core/asig-transitions-core.js`; `functions/core/asig-invariant.js` | **IMPL** basico — `asig.repository.ts` assign/release + invariantes I1/I9 cubiertas. **NO hay ref-healing**. | state-machine.behavior.test.ts (1 — assign/release libera stock) | **PARTIAL**: `asig-ref-healing` no portado. Ver CHANGELOG-asig-ref-clamp-reconcile-2026-11-26. Legacy sigue single source. |
| 10 | Compromiso y liberacion stock | `src/pure/stock-breakdown.js`, `src/pure/stock-realmente-disponible.js` | **IMPL** — `stock.repository.ts` reserve/release/commitDelivery; invariantes I1, I5, I9 (`invariants.test.ts`) | Ya existentes (invariants.test.ts) | — |
| 11 | Importacion Excel Reparto | `index.html:23139` (Revision Excel orderNum) | **PARCIAL** — `reparto.repository.ts` tiene addItem/listItems; parseo Excel es UI-side (legacy). | — | **PARTIAL**: parsing Excel fuera de scope backend. Requiere endpoint `/tx/repartos/import` + validacion. |
| 12 | Transito depositos 11/12 | `src/pure/warehouse-constants.js:17` `DEP_FISICO=11`, `DEP_TRANSITO=12`; `src/domains/sap-integration-modal.js`; CRITICO bug v1575 | **AUSENTE** en modern como logica de negocio. Las migrations 023_depositos.sql existen (en Frente A branch) pero no estan en main. | — | **PARTIAL**: logica dep11/12 reparto no portada. Legacy sigue single source. Portar depende de Frente A merge. |
| 13 | Buyer y notas de credito | `src/domains/rendiciones.js` + buyer approve flows | **IMPL** — `buyer.repository.ts` + `routes/buyer.ts` + `__tests__/buyer.*.test.ts` | Tests existentes | — |
| 14 | Forecast | `src/domains/forecast.js` + Python `scripts/forecast/` | **IMPL** — `forecast.repository.ts` + `routes/forecast.ts` + `__tests__/forecast.*.test.ts` | Tests existentes | Pipeline Python separado. |
| 15 | Targets y altas VDI | `src/domains/targets.js` + alta cliente flow | **IMPL** — `targets.repository.ts` + `routes/targets.ts` + `__tests__/targets.*.test.ts` | Tests existentes | migrations 025_target_altas_normalize.sql en Frente A (no main). |
| 16 | Planner Kanban | `src/domains/planner/*`; `functions/core/planner-stage-change-core.js` | **IMPL** — `planner.repository.ts` + `routes/planner.ts` + `planner.repository.test.ts` + `planner.routes.test.ts` | Tests existentes | — |
| 17 | Exportaciones segun rol | `src/domains/exports-*.js` (core, advanced, reparto, sap) | **IMPL** — `exports.repository.ts` + `routes/exports.ts` + `exports.repository.test.ts` + `exports.routes.test.ts` | Tests existentes | — |
| 18 | Seguimiento comercial + campos historicos | `src/domains/visitas.js`, `src/domains/campanias.js` | **IMPL** — `seguimiento.repository.ts` + `routes/seguimiento.ts` + tests | Tests existentes | migrations 019_seguimiento_comercial.sql presente. |
| 19 | Notificaciones + worker | `src/domains/notificaciones.js` + Firestore collection | **IMPL** parcial — `notifications.repository.ts` persiste queued; **worker fuera de scope**. | idempotency.behavior.test.ts (4 — notifications idempotentes) | **PARTIAL**: worker para draining queue -> email real no portado. Documentado en comments del repo. |
| 20 | Idempotencia | Legacy: `requestId`, `syncBatchId`, `revisionWaitlist.max` + firestore transactions | **IMPL** — `notifications.idempotency_key UNIQUE`; `pedidos.sync_batch_id UNIQUE`; `ON CONFLICT DO NOTHING`; SELECT race-safe | idempotency.behavior.test.ts (9 — notifications idempotente, race 10 paralelos, syncBatchId dedup, confirm idempotente) | Fixture-mode: concurrencia real requiere DB. Test de 10 paralelos usa Promise.all y pasa en fixture + logica igual en DB-mode. |
| 21 | Roles y permisos | `firestore.rules` (hasOnly whitelist); `src/domains/admin-users.js` | **IMPL** — `middleware/auth.ts` (requireAuth/requireRole/assertVendorScope); `routes/permissions.ts` + `permissions.repository.ts` + tests | authz-tx.behavior.test.ts (13 — 401/403 verticales y horizontales, admin bypass) | — |

### Resumen estados

| Estado | Count | Notas |
|---|---|---|
| **IMPL** (full paridad) | 13 | 1, 2, 5, 6, 10, 13, 14, 15, 16, 17, 18, 20, 21 |
| **PARTIAL** (funcional pero gaps portar) | 7 | 3 (auto-confirm sched), 7 (TTL sched), 8 (FIFO job), 9 (ref-healing), 11 (import Excel), 12 (dep 11/12), 19 (worker email) |
| **OUT_OF_SCOPE by design** | 1 | 4 (SAP, R14 I7 preservado en legacy) |

## Tests de comportamiento agregados (36 nuevos)

### `state-machine.behavior.test.ts` (14 tests)

- R17 §7.1 transiciones legales: pending->confirmed, pending->cancelled, confirmed->cancelled, cancelled->X ilegal (2), pedido inexistente (1) = **6 tests**
- R17 §7.2 orderNumber: null al crear, monotonico unico (5 pedidos distintos), idempotente en confirm 2x = **3 tests**
- R17 §7.5 §7.6 backorder split: sin BO cuando disp>=qty, BO 30 cuando disp=50 qty=80, BO full cuando disp=0, BO registrado en repo = **4 tests**
- R17 §7.9 ASIG: assign consume, release libera = **1 test**

### `idempotency.behavior.test.ts` (9 tests)

- R17 §7.20 notifications: mismo key + same uid dedup, mismo key + distinto uid no dedup, race 10 paralelos -> 1 insert 9 skip, key vacia rechazada = **4 tests**
- R17 §7.20 pedidos syncBatchId: mismo batch devuelve existente, null batch no dedup = **2 tests**
- R17 §7.20 confirm idempotente: 2x confirm no duplica reserva stock, orderNumber preservado = **2 tests**
- Confirm seriado 5 veces: orderNumber inmutable, stock reservado 1 vez = **1 test**

### `authz-tx.behavior.test.ts` (13 tests)

- R17 §8 401 sobre /tx/*: POST /tx/pedidos sin token, GET sin token, confirm sin token, bearer vacio, firma invalida = **5 tests**
- R17 §8 vertical (rol): VDE puede crear pero no confirmar = **2 tests**
- R17 §8 horizontal (vendor scope): v1 no crea para v2 (403), admin si, v1 no lee pedido de v2, v1 lee el suyo, confirm cross-vendor 403 = **5 tests**
- R17 §7.21 admin-only (ASIG assign): vendedor rol -> 403 = **1 test**

## Verificaciones adicionales R17 §8 (auth/authz middleware)

- `requireAuth`: `middleware/auth.ts:68` lee Bearer, verifica JWT via `verifyTestJwt` o `verifyFirebaseIdToken`, inyecta `auth` ctx. Hardening R11 §10: `iss`/`aud`/`maxIatAgeSec` validados.
- `requireRole(allowed[])`: `middleware/auth.ts:97` 403 default-deny.
- `assertVendorScope(auth, targetVendorKey)`: `middleware/auth.ts:121` admin bypass; sino `auth.vendorKey === target`.
- Cobertura: `requireAuth` activo en 12 archivos de routes (todos los /tx/* excepto health). `requireRole` + `assertVendorScope` en todos los handlers de pedidos/asig/waitlist/reparto.

### Revocacion (user active=false → 403)

**NO TESTED directamente** — el active=false check NO esta en modern/middleware/auth.ts. Esto se deriva del claim JWT (si el IdP emite token con `active=false` custom claim). Legacy valida `active=true` en firestore.rules. **GAP** documentado: portar check a middleware requiere decidir donde vive el flag `active` en modern (users table ya tiene columna, pero el middleware no la lee).

## Idempotencia (R17 §7.20) — invariantes verificadas

1. **`notifications.idempotency_key UNIQUE`** por `(target_uid, idempotency_key)`: constraint SQL en `020_notifications.sql`. Repo usa SELECT -> INSERT ON CONFLICT DO NOTHING -> SELECT re-fetch (race-safe). Test race Promise.all x10 pasa en fixture (misma logica).
2. **`pedidos.sync_batch_id UNIQUE`**: constraint en `009_pedidos_r14.sql` (ya en origin/main migrations). Repo `findBySyncBatch` previo al insert.
3. **`confirm()` idempotente**: `order_number` solo se asigna si NULL; `state='confirmed'` ya -> early return.
4. **`backorder` split no duplica**: segundo `confirm` ve `line.estado != 'pending'` y skip.

## Reglas documentadas como PARTIAL (falta portar de legacy)

| # | Regla | Pieza faltante | Impacto si no se porta |
|---|---|---|---|
| 3 | Auto-confirm scheduler | Cloud Scheduler job + endpoint `/admin/auto-confirm/tick` | Pedidos pending > 10 min quedan colgados en modern. Legacy sigue respondiendo. |
| 7 | Waitlist TTL 7d | Scheduler + batch delete | Waitlists viejos nunca se purgan en modern. |
| 8 | FIFO virtual ASIG | Trigger/job BO -> ASIG cuando entra stock | BO no se promociona automatico en modern. |
| 9 | ASIG ref-healing | `asig-ref-healing.js` portado | ASIG con pedido_id corrupto no se auto-corrige. |
| 11 | Import Excel reparto | Parsing + validacion server-side | UI-side legacy sigue single source. |
| 12 | Dep 11/12 logic | Portar `warehouse-constants.js` + reparto transito | Reparto en modern no distingue fisico vs transito. |
| 19 | Worker queue email | Worker async + SMTP + retry | Emails quedan en `queued` state indefinido. |

Estos gaps **no bloquean** paridad funcional del /tx/* core (pedidos, stock, ASIG, BO basicos, waitlist create, reparto CRUD). Requieren decision explicita de scope para cada uno.

## Resultado gate pre-push

- Legacy test:unit — **3734 tests PASS (272 files)** en 23s
- Modern `@shimano/api` test — **545 tests PASS (42 files)** en 10s
- Legacy typecheck tsc --noEmit — PASS
- Modern typecheck tsc --noEmit — PASS
- **Total 4279 tests PASS**

## NO modificado

- `functions/` (preservado R14 I7)
- `firestore.rules` (prod rules no tocadas)
- Frecuencias SAP (no se escribio a SL en modern)
- Reglas de negocio existentes (solo tests)
- Schema DB (migrations 021-029 Frente A no incluidas, viven en su propia rama #1537)

## Entregables

- `R17_FRENTE_C_REGLAS_PARIDAD.md` (este archivo)
- 3 archivos de tests nuevos en `modern/apps/api/__tests__/behavior/`
- PR DRAFT pendiente de crear.
