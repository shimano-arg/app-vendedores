# R23 Frente B — Inventario sincronizaciones entrantes y scheduled

**Fecha:** 2026-12-02.
**Scope:** Cloud Functions scheduled (`onSchedule`) que leen o escriben contra SAP/BQ/Firestore y que pueden verse afectadas por un handoff del escritor SAP.

**Regla R23 §6.4:** NO cambiar frecuencias para justificar ahorros. NO desactivar funciones scheduled sin autorización. Inventario documental.

## 1. Inventario de Cloud Functions scheduled (18 CFs)

### 1.1 Lectoras SAP → App/BQ (grupo de riesgo handoff)

| CF | Frecuencia | Lee | Escribe | Consumidor |
|---|---|---|---|---|
| `syncSapInvoicesToApp` | every 15 min | SAP SL `/Invoices` lineage Invoice→SO→SQ | `pedidos.{transferidoSAP,invoicedQty}`, `sap_sync_log/{iso}` | Planner "Facturado" |
| `syncSapOrdersToApp` | every 15 min (prev 60) | SAP SL `/Orders` paginado $skip=0..500 | `pedidos.transferidoSAP.orderDocEntry` | Planner "Pendiente de facturar" |
| `syncSapPaymentsToApp` | every 15 min | SAP SL `/Invoices` DocTotal+PaidToDate | `pedidos.{paidAmount,invoicedAmount,paidStatus}` | Planner "Cobrado" |
| `syncSapCatalogStockCF` | every 5 min | SAP SL `/Items` snapshot stock | `app_config/stock_snapshot`, `alerts/stock_sync_stale` | Modal "disponible" |
| `syncInvoicesBqIncrementalCF` | every 5 min | SAP SL `/Invoices` incremental | BigQuery `shimano_app.sap_invoices_*` | Tablero BI Cobranzas |
| `syncSapDocTotalsToApp` | every 30 min | SAP SL `/Quotations` DocTotal re-sync | `pedidos.docTotal` | Planner totales |
| `syncSapQuotationClosuresToApp` | every 15 min | SAP SL `/Quotations` manual close detection | `pedidos.stage='closed'` | Planner "Cerrado manual" |
| `checkSapSlHealthCF` | every 5 min | SAP SL `/Login` health ping | `app_config/sap_sl_health` | Panel ctrl widget |

**Subtotal: 8 CFs lectoras SAP.** Carga aproximada: ~62 corridas/hora = ~1488/día.

### 1.2 Escritoras SAP

**Ninguna CF scheduled escribe a SAP.** Las escrituras ocurren vía:

- `onPedidoConfirmedSendToSap` (trigger Firestore `onDocumentWritten` — no scheduled) que invoca `functions/core/auto-send-sap-core.js:1115`.
- `autoConfirmPendingPedidosCF` (scheduled every 2 min) setea `stage='confirmed'` → el trigger anterior hace el POST (indirecto).

Un handoff del **escritor** afecta al trigger y, por consecuencia, a `autoConfirmPendingPedidosCF` como productor del input. Las 8 lectoras no se ven afectadas.

### 1.3 CFs app/Firestore no-SAP (baja prioridad handoff)

| CF | Frecuencia | Propósito |
|---|---|---|
| `syncCarteraVendorScheduled` | daily 04:00 ART | Snapshot BQ `v_cartera_vendor` → `cartera_vendor/{vendorKey}` |
| `scheduledTransitoSafetyNet` | every 60 min | Safety-net E3 reparto-dep12 (OFF default via flag) |
| `expireAsigLinesTTLCF` | daily 03:00 ART | TTL 60d líneas ASIG → `state='expired'` |
| `expireStockAsignadoWaitlistsCF` | daily 04:00 ART | TTL 7d waitlists stock-asignado-batch |
| `sqCancelExpiredCF` | daily 04:30 ART | Auto-cancel SQs confirmadas >15d (shadow default) |
| `autoConfirmPendingPedidosCF` | every 2 min | `pending` → `confirmed` tras 10 min timeout |
| `resolvePedidoCardCodeCF` | every 15 min | Backfill `clientCardCode` faltante |
| `reconcilePedidosAppOnlyCF` | every 15 min | Re-send pedidos con `sap_item_not_found_all_lines` |
| `dailyFirestoreBackup` | daily 02:00 ART | Export Firestore → GCS |
| `recomputeClientBuyerStats` | daily 03:00 ART | Agregados ventas por cliente (BQ → Firestore) |

**Subtotal: 10 CFs no-SAP-readers.** Solo `autoConfirmPendingPedidosCF` tiene impacto en el handoff (alimenta al trigger escritor).

## 2. Última ejecución OK

**No ejecutado en este frente**: requiere `gcloud logging read` o Firebase Console. Método documentado:

```bash
gcloud logging read \
  'resource.type="cloud_scheduler_job" AND severity>=INFO' \
  --freshness=24h \
  --project=app-vendedores-shimano \
  --limit=50 \
  --format='table(timestamp, resource.labels.job_id, textPayload)'
```

Alternativa: cada CF escribe `console.log('<name> summary', {...})` al finalizar. `firebase functions:log --only <name> --limit 5` muestra última corrida.

CFs con doc audit persistente (`sap_sync_log`, `asig_ttl_log`, `sq_cancel_log_shadow`, `alerts/stock_sync_stale`) ofrecen trail > 30d (Cloud Logging TTL).

## 3. Dependencias cruzadas (lectura)

```
  SAP SL  <--GET--  syncSapInvoicesToApp -----> pedidos.invoicedQty -----> Planner "Facturado"
          <--GET--  syncSapOrdersToApp -------> pedidos.orderDocEntry ---> Planner "Pendiente"
          <--GET--  syncSapPaymentsToApp -----> pedidos.paidStatus -------> Planner "Cobrado"
          <--GET--  syncSapCatalogStockCF ----> app_config/stock_snapshot > Modal "disponible"
          <--GET--  syncInvoicesBqIncrementalCF > BQ shimano_app ----------> Tablero BI
          <--GET--  syncSapDocTotalsToApp ----> pedidos.docTotal ----------> Planner totales
          <--GET--  syncSapQuotationClosuresToApp > pedidos.stage=closed --> Planner cerrado
          <--GET--  checkSapSlHealthCF -------> app_config/sap_sl_health ---> Panel ctrl

  SAP SL  <--POST-- auto-send-sap-core.js (legacy, trigger) ← pedidos.state=confirmed
                                                                      ↑
                                              autoConfirmPendingPedidosCF (cada 2 min)
```

Riesgo del handoff: 100% del lado **escritura**. Lectoras indiferentes.

## 4. Plan prohibido R23 §6.4

- NO se propone cambiar frecuencias.
- NO se propone desactivar ninguna CF.
- Toda la operación de certificación/handoff en `R23_FRENTE_B_HANDOFF_ENSAYO.md` opera sobre datos sintéticos + fake SL, SIN tocar estas CFs.

## 5. Modo shadow

Patrón canónico documentado en `syncSapInvoicesToApp` (`functions/index.js:302-308`):

> En SHADOW MODE (default): lee Invoices SAP, resuelve lineage Invoice→SO→SQ,
> matchea con pedidos-app por transferidoSAP.docEntry. NO modifica pedidos.
> Escribe log de resultado a `sap_sync_log/{isoTimestamp}` para inspeccion.
> Modo se cambia editando `app_config/sap_sync_state.mode` a 'active' en E5.

Replicado en el adapter moderno via `SAP_ADAPTER_ENABLED=false` → adapter devuelve `ambiguous` sin tocar HTTP, outbox persiste fila como `ambiguous` para audit.
