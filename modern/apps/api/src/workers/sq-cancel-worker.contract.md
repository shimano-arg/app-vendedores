# R24 P11.B — Contrato legacy `sqCancelExpiredCF`

Base extraida de `functions/core/sq-cancel-core.js` + `functions/index.js`
(bloque `export const sqCancelExpiredCF`, lineas 2695-2781). No se modifica
el legacy. Esta hoja fija la paridad que debe cumplir el worker moderno.

## 1. Disparador

- **Cron:** `30 4 * * *` en `America/Argentina/Buenos_Aires` -> 04:30 ART.
- **Timezone:** ART (Buenos Aires). El inventario P10.E confirma el mismo horario.
- **Retries Firebase:** 1 (nativo onSchedule). Modern: el scheduler HTTP ya
  maneja retries externos; el tick es idempotente.
- **Memoria/timeout:** 512 MiB / 540 s (legacy). Modern delega al runtime
  Node del API.

## 2. Umbral y antiguedad efectiva

- **TTL_DAYS:** 15 (constante legacy linea 27).
- **Timestamp base:** `pedido.confirmedAt` (Firestore). Equivalente PG:
  `pedidos.confirmed_at`.
- **Comparacion:** `ageDays > TTL_DAYS` (estricto mayor, linea 87: `if
  (ageDays <= TTL_DAYS) return;`). Umbrales = NO entran.
- **Faltante de `confirmedAt`:** skip del pedido (no sabemos edad -> no
  cancelamos, linea 79).

## 3. Estados elegibles

- Header: `pedido.stage === 'confirmed'` (legacy) -> PG `pedidos.state =
  'confirmed'` (migracion 001_init.sql CHECK).
- Lineas: `line.state === 'confirmed'` con `qtyOpen > 0` (lineas 96-102).
  En PG: `pedido_lineas.estado = 'confirmed' AND qty_open > 0`.
- **Requisito SAP:** `pedido.transferidoSAP.docNum` existe (viajo a SAP).
  En PG: `pedidos.doc_num IS NOT NULL`.
- **Cerrado:** excluir pedidos con `closedAt != null` (query legacy linea 70
  `where('closedAt','==',null)`).

## 4. Exclusiones (verificacion SAP Fase C)

El legacy consulta SAP antes de cancelar via `verifySqCanBeCancelled`
(lineas 128-177). El worker moderno encola el pedido candidato pero deja
que el `adapter.sendToSAP(eventType='quotation.cancel')` haga la
verificacion real. En fail-closed (adapter deshabilitado), **NO cancela**.

Casos que el legacy skipea:
1. SQ no encontrada en SAP (`SQ no encontrada en SAP`).
2. SQ ya cerrada/cancelada (`Cancelled=='tYES'` o `DocumentStatus=='bost_Close'`).
3. SQ con DocumentStatus != `bost_Open`.
4. SQ con Delivery/Order asociada (`TargetType in {15,17}`).

En Modern: todas las decisiones de exclusion viven en el adapter (contract
preservado). El worker SOLO filtra por antiguedad + estado + doc_num.

## 5. Factura asociada

El legacy NO consulta la tabla factura. Confia en el check `TargetType`
del SAP SL (Delivery = 15, Order = 17). Modern, para paridad local, agrega
un filtro extra: excluir pedidos con `factura_referencias` vigente
(JOIN LEFT por `pedido_id` + `doc_type IN ('FA','FB','FC')`). Si hay
factura, el pedido NO deberia tener lineas `confirmed` con qty_open>0
(la invoice_sync las habria pasado a `invoiced`), pero el filtro es
defense-in-depth.

## 6. Idempotencia

- **Clave:** `sq-cancel:<pedido_id>:<doc_num>` + bucket diario
  `YYYY-MM-DD` para evitar re-emitir la cancelacion el mismo dia si el
  worker reintenta.
- **Outbox:** encolar en `sap_outbox` con `event_type='quotation.cancel'`
  y `aggregate_type='pedido'`, `aggregate_id=pedido_id`. Dedupe nativo
  por `UNIQUE(idempotency_key)` + `UNIQUE(aggregate_type, aggregate_id,
  event_type)` (schema 032).
- **claim_token (PR #1628, R24 P1.B):** si el row ya tiene `claim_token`
  vivo de otro worker, SKIP LOCKED lo salta. Modern reutiliza el pool.

## 7. Reintentos y manejo de errores

- SAP 2xx -> adapter acknowledged. Worker loguea `sq_cancel_log` modern.
- SAP 4xx (SQ no cancellable) -> adapter error. Worker marca `skipped`
  con reason. NO reintenta en el proximo tick (idempotency bucket).
- SAP 5xx / timeout -> adapter `ambiguous`. Outbox queda pending, se
  reintenta en el `sap-outbox-drain` normal. El worker loguea
  `ambiguous` sin incrementar `cancelledCount`.
- Error PG -> captura + log + continue (no rompe el tick completo).

## 8. Logging y auditoria

- Collection legacy Firestore:
  - `sq_cancel_log_shadow` en shadow (default).
  - `sq_cancel_log` en active.
  - `sq_cancel_skipped_log` con los pedidoIds saltados.
- Modern mapea a `operations_log` type `sq_cancel_sweep` con payload:
  `{ ranAt, mode, candidatesCount, cancelledCount, skippedCount,
  errorsCount, candidates: [...], skipped: [...], errors: [...] }`.
  Shadow mode === `enabled=false`: emitimos payload pero sin encolar a
  SAP.

## 9. Fail-closed / kill switch

- Env `SQ_CANCEL_WORKER_ENABLED` default `false` (NO corre).
- Env `SAP_ADAPTER_ENABLED` default `false` (no POST real). Si el worker
  se activa pero el adapter no, el worker queda en shadow: candidatos +
  log, sin cancelar.
- El scheduler (cron-config.yaml) NO se anade al despliegue inicial.
  Entra en main en `enabled: false`.

## 10. Permisos

- El worker es internal-only, como el resto (`POST /internal/...` detras
  de `X-Service-Token`). No requiere admin-user.
- La version "bulk manual admin" del legacy (`runSqCancelManualBulk`) NO
  entra en P11.B. Queda para una ruta futura (`admin.sq-cancel-bulk`).

## 11. Modos legacy -> modern

| Legacy mode | Modern equivalente |
| ----------- | ----------------- |
| `shadow`    | `enabled=false` o `SAP_ADAPTER_ENABLED=false` -> candidatos + log, sin outbox. |
| `active`    | `enabled=true` + adapter real -> enqueue outbox `quotation.cancel`. |

## 12. Diferencias aceptadas

- Modern NO hace `POST /Quotations({id})/Cancel` directo: encola a
  outbox y el adapter se ocupa. Preserva la invariante R18 §9 (pedidos
  nunca tocan SAP directo desde workers; siempre via outbox + adapter).
- Modern NO manda email a Santi en el tick (legacy Fase C). Ese email
  queda fuera de scope P11.B, puede sumarse como notificacion
  `in_app` type `sq_cancelled_batch` por `notifications-worker`.
- Modern no actualiza `pedido_lineas.estado='cancelled'` automaticamente
  en el tick: espera el ack SAP via `sap-outbox-worker.reconcile` para
  disparar la transicion (patron outbox + reconcile).

## 13. Checklist paridad

- [x] TTL_DAYS=15, comparacion estricta `>`
- [x] Base: `confirmed_at`
- [x] Estado header: `confirmed`
- [x] Lineas: `confirmed` con `qty_open>0`
- [x] Requiere `doc_num IS NOT NULL`
- [x] Excluir `closed_at IS NOT NULL`
- [x] Idempotencia por bucket diario
- [x] Fail-closed sin adapter habilitado
- [x] Log a `operations_log`
- [x] Cron 04:30 ART
- [x] Flag default off en main
