# R18 Frente C — 7 reglas comerciales PARTIAL + SAP outbox simulado

Fecha: 2026-12-01. Baseline `origin/main@9fd0dca8`.
Rama: `feat/r18-frente-c-reglas-sap-outbox-20261201`.

## Alcance

Portar las 7 reglas que R17 Frente C dejo marcadas como PARTIAL (ver
`R17_FRENTE_C_REGLAS_PARIDAD.md` rows 3, 7, 8, 9, 11, 12, 19) y añadir el
patron Transactional Outbox para SAP (§9), con adapter MOCK (sin HTTP real).

## Resumen ejecutivo

- Legacy: no se toco `functions/`, ni `firestore.rules`, ni frecuencias SAP.
- Modern: 545 tests PASS -> **647 tests PASS** (+ 102 tests nuevos).
- Migracion `032_sap_outbox.sql` (idempotente).
- Nuevas tablas: `sap_outbox` + `migration_quarantine`.
- Nuevos modulos:
  - `src/sap/adapter.ts` (MOCK, sin HTTP)
  - `src/sap/outbox-worker.ts`
  - `src/repositories/sap-outbox.repository.ts`
  - `src/repositories/migration-quarantine.repository.ts`
  - `src/repositories/ref-healing.repository.ts`
  - `src/repositories/reparto-import.repository.ts`
  - `src/workers/auto-confirm-worker.ts`
  - `src/workers/waitlist-ttl-worker.ts`
  - `src/workers/bo-asig-fifo-worker.ts`
  - `src/workers/notifications-worker.ts`
  - `src/middleware/service-token.ts`
  - `src/routes/internal.ts`
  - `src/routes/reparto-import.ts`
- Nuevo `cron-config.yaml` (documentacion, no se despliega).
- 10 archivos de tests nuevos en `__tests__/behavior/`.

## Matriz de implementacion (R18 §9 + §10)

| Seccion | Regla | Estado R17 | Estado R18 | Archivos clave | Tests |
|---|---|---|---|---|---|
| §9 | SAP Transactional Outbox simulado | nuevo | **IMPL** | `sap/adapter.ts`, `sap/outbox-worker.ts`, `repositories/sap-outbox.repository.ts`, `migrations/032_sap_outbox.sql`, `pedidos-tx.repository.ts` (hook) | 18 behavior tests |
| §10.1 | Auto-confirm pending > 10 min | PARTIAL | **IMPL** | `workers/auto-confirm-worker.ts`, `pedidos-tx.repository.ts` (`listPendingOlderThan`, `autoConfirmPending`), `routes/internal.ts` | 9 behavior tests |
| §10.2 | TTL Waitlist | PARTIAL | **IMPL (deteccion+notificacion)** | `workers/waitlist-ttl-worker.ts`, `waitlist.repository.ts` (`listStaleWaitlists`), `routes/internal.ts` | 7 behavior tests |
| §10.3 | FIFO virtual BO -> ASIG | PARTIAL | **IMPL** | `workers/bo-asig-fifo-worker.ts`, `backorder.repository.ts` (`promoteBackordersFIFO`), `routes/internal.ts` | 8 behavior tests |
| §10.4 | Ref-healing | PARTIAL | **IMPL (deteccion+quarantine no destructiva)** | `repositories/ref-healing.repository.ts`, `repositories/migration-quarantine.repository.ts`, `migrations/032_sap_outbox.sql` (tabla quarantine) | 10 behavior tests |
| §10.5 | Excel Reparto import | PARTIAL | **IMPL (CSV, sin xlsx)** | `repositories/reparto-import.repository.ts`, `routes/reparto-import.ts` | 18+7 behavior tests |
| §10.6 | Dep 11/12 breakdown | PARTIAL | **IMPL** | `stock.repository.ts` (`computeStockBreakdown`) | 7 behavior tests |
| §10.7 | Worker notificaciones | PARTIAL | **IMPL (mock email)** | `workers/notifications-worker.ts`, `notifications.repository.ts` (`claimQueued`, `markSent`, `markFailed`), `routes/internal.ts` | 9 behavior tests |
| §9 (routes auth) | service-token middleware | nuevo | **IMPL** | `middleware/service-token.ts`, `routes/internal.ts` | 9 behavior tests (en `internal-routes`) |

### Estados finales respecto R17

| Estado | R17 count | R18 count | Delta |
|---|---|---|---|
| **IMPL** | 13 | **20** | +7 |
| **PARTIAL** | 7 | 0 | -7 |
| **OUT_OF_SCOPE by design** | 1 | 1 | 0 |

Nota: la unica regla fuera-de-scope sigue siendo integracion SAP real
(R14 I7 preservado; `functions/` single source).

## §9 SAP Transactional Outbox — detalle de diseño

### Tabla `sap_outbox`

```
sap_outbox (
  id UUID,
  aggregate_type ('pedido'|'nota_credito'|'alta_cliente'|'reparto'),
  aggregate_id, event_type,
  payload JSONB,
  state ('pending'|'sent'|'acknowledged'|'failed'|'ambiguous'),
  attempts, last_error,
  sap_doc_num, sap_response JSONB,
  idempotency_key UNIQUE,
  next_retry_at, processed_at,
  created_at, updated_at,
  UNIQUE (aggregate_type, aggregate_id, event_type)
)
```

Con triggers:
- `trg_sap_outbox_updated_at` — mantiene `updated_at`.
- `trg_sap_outbox_notify` — `pg_notify('sap_outbox_channel', ...)` al insertar.

### Hook en pedidos-tx.repository.confirm

En la misma transaccion que:
1. UPDATE pedido state='confirmed'
2. INSERT backorder_items (si split)
3. stock_snapshots UPDATE

se añade:

4. **INSERT sap_outbox** via `sapOutboxRepo.enqueue(..., trx)` — idempotente
   por el UNIQUE `(aggregate_type, aggregate_id, event_type)`.

Si el confirm es rollback por error, el outbox entry tambien hace rollback
(atomicidad garantizada por la transaccion PG).

### Adapter MOCK

`createMockSapAdapter(defaultMode)` con modos:
- `success` -> `{ok:true, docNum: <derivado de key>}`
- `ambiguous` -> `{ok:false, ambiguous:true}` (no cache)
- `error` -> `{ok:false, error:'...'}`
- `duplicate` (interno) -> mismo docNum si la key ya se vio.

`docNum` derivado de `idempotencyKey` por hash (900000 + h%100000) para
ser determinista pero fuera del range `order_number` (>=100000).

### Worker SAP outbox

`createSapOutboxWorker(outboxRepo, adapter, opts)`:

- `tick()`: `claimPending(batchSize)` (marca sent + attempts++) + por cada
  entry llama `sendToSAP`. Decide:
  - OK -> `markAcknowledged(id, docNum, response)`
  - ambiguous + attempts < max -> `markAmbiguous(id, error, retryDelay)`
  - ambiguous + attempts >= max -> `markFailed(...)`
  - error -> `markFailed(...)`

- `reconcile(olderThanMs)`: toma entries `sent`/`ambiguous` stuck,
  reenvia con el mismo `idempotencyKey`. El adapter devuelve `duplicate:true`
  si ya los habia visto -> cierra como `acknowledged`.

### Manejo de respuesta ambigua

Secuencia:
1. tick 1: adapter responde ambiguous. Estado `ambiguous`, `attempts=1`,
   `next_retry_at = now + retryDelayMs`.
2. tick 2 (tras retry): `claimPending` toma ambiguos con
   `next_retry_at <= NOW()`. Reenvia con MISMO `idempotencyKey`.
3. Si adapter responde success -> `acknowledged`.
4. Si adapter responde ambiguous repetido y `attempts >= maxAttempts` ->
   `failed`.

## §10 Reglas — detalle

### §10.1 Auto-confirm

- `POST /internal/auto-confirm/run` con service-token.
- Config via cron-config.yaml: `*/2 * * * *` (preserva legacy).
- Default `olderMinutes=10`, `limit=100`.
- Kill switch: `enabled: false` -> `{skipped:'disabled'}`.
- Idempotencia:
  - `confirm` es idempotente (ya-confirmed retorna as-is).
  - 2 workers paralelos -> cada uno ve los pending, ambos intentan confirm,
    el `SELECT FOR UPDATE` serializa. Confirm 2 veces no duplica outbox.

### §10.2 TTL Waitlist

- `POST /internal/waitlist-ttl/run`.
- Default `olderDays=7`.
- **NO BORRA**. Para cada waitlist no-materializada con `created_at` viejo:
  encola `notifications` tipo `waitlist_resolved` channel `in_app` al vendedor
  duenio.
- Idempotencia: `idempotencyKey = waitlist-ttl-aged:<id>:<YYYY-MM-DD>` -
  no re-notifica el mismo dia.
- Respeta feedback v974 2026-09-17: "Lista de Espera NO compromete stock".

### §10.3 FIFO virtual BO -> ASIG

- `POST /internal/bo-asig-fifo/run` con `{sku, newStockQty}`.
- `promoteBackordersFIFO(sku, newStockQty)`:
  - Toma BOs open ordenados por `created_at ASC`.
  - Absorbe hasta agotar el stock.
  - Marca `resolved_at` cuando `qty_pendiente == 0`.
- Concurrencia: `FOR UPDATE` sobre backorder_items (DB-mode). En fixture
  el single-process scheduler es seguro por el loop sincrono.

### §10.4 Ref-healing (NO DESTRUCTIVO)

- `scan()` detecta refs invalidas en `pedido_lineas.sku` y `backorder_items.sku`
  (anti-join contra `productos.sku`).
- `heal({issues, apply})`:
  - `renamed_sku_1to1` con alias documentado + `apply=true` -> fix fila (fixture).
    DB-mode: queda `skipped` pending decision explicita.
  - Casos no 1:1 o `missing_sku` -> `quarantineRepo.quarantine(...)` con
    `reason_code` apropiado. No borra fila original.
- Tabla `migration_quarantine` (creada en 032).

### §10.5 Import Reparto (CSV, sin xlsx)

- `POST /tx/repartos/import` JWT admin.
- Acepta `text/csv` o `multipart/form-data` con campo `file`.
- Max body 1 MB (defensa DoS; 413 si excede).
- Headers esperados: `sku, cantidad, destino, observacion`.
- Validacion: sku no vacio, cantidad entero positivo, destino no vacio,
  observacion <= 200 chars, duplicados rechazados.
- Atomico: todo o nada.
- **No usa libreria `xlsx`** (CVEs recurrentes de SheetJS). Parser CSV
  minimal auditable en `reparto-import.repository.ts:parseCsv`. Si se
  decide soportar binario XLSX, añadir `exceljs` streaming tras audit.

### §10.6 Dep 11/12 breakdown

- `stockRepo.computeStockBreakdown(sku, mode)`:
  - `for-sale`: libre dep 11 (ventas inmediatas).
  - `for-reserve`: libre dep 11 + libreTransito dep 11 + libre dep 12.
  - `for-reparto`: libre dep 11 + libre dep 12 (Pablo YA retiro el 12).
- Respeta regla critica feedback v1575/v1576: Pablo reparte dep 12
  6-7 dias antes que dep 11.

### §10.7 Worker notificaciones

- `POST /internal/notifications/drain` con service-token.
- No depende solo de LISTEN/NOTIFY; polling cada 1 min via scheduler.
- `claimQueued(batch)`: en DB-mode `FOR UPDATE SKIP LOCKED` para permitir
  N workers en paralelo.
- Mock email provider en-memoria (`createMockEmailProvider`). No SendGrid
  real.
- Retry: backoff via `attempts++`. Al llegar a `maxAttempts` -> `failed`.
- Idempotencia preservada por `(target_uid, idempotency_key) UNIQUE`
  en 020_notifications.sql.

## Endpoints nuevos

| Metodo | Path | Auth | Section |
|---|---|---|---|
| POST | `/internal/auto-confirm/run` | X-Service-Token | §10.1 |
| POST | `/internal/waitlist-ttl/run` | X-Service-Token | §10.2 |
| POST | `/internal/bo-asig-fifo/run` | X-Service-Token | §10.3 |
| POST | `/internal/notifications/drain` | X-Service-Token | §10.7 |
| POST | `/internal/sap-outbox/drain` | X-Service-Token | §9 |
| POST | `/internal/sap-outbox/reconcile` | X-Service-Token | §9 |
| GET  | `/internal/healthz` | X-Service-Token | — |
| POST | `/tx/repartos/import` | JWT admin | §10.5 |

Todos los `/internal/*` requieren header `X-Service-Token`. El JWT de
usuario NO es suficiente. El secret se configura via `INTERNAL_SERVICE_TOKEN`
env var (en dev/test default = `dev-only-service-token-...`).

## Tests comportamiento agregados (102)

| Archivo | Tests |
|---|---|
| `sap-outbox.behavior.test.ts` | 18 |
| `auto-confirm.behavior.test.ts` | 9 |
| `waitlist-ttl.behavior.test.ts` | 7 |
| `bo-asig-fifo.behavior.test.ts` | 8 |
| `ref-healing.behavior.test.ts` | 10 |
| `reparto-import.behavior.test.ts` | 18 |
| `reparto-import-route.behavior.test.ts` | 7 |
| `notifications-worker.behavior.test.ts` | 9 |
| `internal-routes.behavior.test.ts` | 9 |
| `stock-breakdown.behavior.test.ts` | 7 |
| **Total** | **102** |

## Restricciones R18 cumplidas

- NO se activan escritores productivos (todos en fixture-mode, no PG real).
- NO se envian pedidos reales a SAP (adapter MOCK).
- NO se modifica escritor SAP productivo (`functions/`).
- NO se contrata SendGrid (mock in-memory).
- NO se introducen dependencias inseguras (CSV parser propio, no `xlsx`).
- NO limpieza destructiva en ref-healing (quarantine-only).

## Resultado gate

- **Modern @shimano/api test**: 647 PASS (0 fail).
- **Modern typecheck**: PASS.
- **Legacy `functions/`**: intacto (no se toco).

## Entregables

- Migration `modern/packages/db/migrations/032_sap_outbox.sql`.
- Schema types `modern/packages/db/src/schema.ts` (+SapOutboxTable, +MigrationQuarantineTable).
- Workers:
  - `modern/apps/api/src/workers/auto-confirm-worker.ts`
  - `modern/apps/api/src/workers/waitlist-ttl-worker.ts`
  - `modern/apps/api/src/workers/bo-asig-fifo-worker.ts`
  - `modern/apps/api/src/workers/notifications-worker.ts`
- SAP:
  - `modern/apps/api/src/sap/adapter.ts` (MOCK)
  - `modern/apps/api/src/sap/outbox-worker.ts`
- Repos:
  - `modern/apps/api/src/repositories/sap-outbox.repository.ts`
  - `modern/apps/api/src/repositories/migration-quarantine.repository.ts`
  - `modern/apps/api/src/repositories/ref-healing.repository.ts`
  - `modern/apps/api/src/repositories/reparto-import.repository.ts`
- Routes:
  - `modern/apps/api/src/routes/internal.ts`
  - `modern/apps/api/src/routes/reparto-import.ts`
- Middleware:
  - `modern/apps/api/src/middleware/service-token.ts`
- Config:
  - `modern/apps/api/cron-config.yaml` (documentacion, no deployado).
- Tests nuevos: 10 archivos en `modern/apps/api/__tests__/behavior/`.
- `R18_FRENTE_C_REGLAS_SAP_REPORT.md` (este archivo).
