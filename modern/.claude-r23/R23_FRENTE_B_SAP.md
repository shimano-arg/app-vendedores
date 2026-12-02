# R23 Frente B — SAP revalidación + handoff ensayado

**Baseline:** `origin/main@4414a4bd` (R22 PR #1580 mergeado).
**Rama:** `r23/frente-b-sap-handoff-cert`. **Fecha:** 2026-12-02.
**Modo:** autonomía controlada, fake SL, sin SAP real.

<!-- CI re-trigger: 2026-12-02 cierre R23 -->


## Hallazgos

**Revalidación 9 escenarios PG:** 30/30 PASS (21 fixture + 9 PG con embedded-postgres). Comando: `REQUIRE_PG=1 pnpm --filter @shimano/api test -- sap-9-scenarios-pg.behavior.test.ts`. Los 9 escenarios R22 cubren happy path, idempotencia NumAtCard duplicada, session+relogin, timeout, 401, 500, ambiguous_but_created, concurrencia multi-worker, recovery inflight.

**PG-5 runtime gap detectado y corregido:** el parser `pg.types.setTypeParser(20, parseInt)` solo estaba en el test. En producción `sap_doc_num` (BIGINT) vendría como string y causaría silent drift. Aplicado en `packages/db/src/client.ts` como side-effect de módulo — todo consumidor de `@shimano/db` lo recibe. Post-fix: 30/30 pasan y `pnpm --filter @shimano/db build` queda limpio.

**Contrato comercial preservado:** endpoint `POST /b1s/v1/Quotations` (match exacto con `auto-send-sap-core.js:1115`). `NumAtCard` canal de idempotencia (sin header `U-IDempotencyKey`, igual que legacy). Login+cookie B1SESSION con reauth en 401. Grid 20 campos: 13 MATCH, 7 deltas (DocDate, DocDueDate, TaxDate, Comments, DiscountPercent, U_TipoGasto, Series) cubiertos por **pass-through**: si el caller enqueuea un payload con `CardCode + DocumentLines`, el adapter solo añade `NumAtCard` y conserva el resto. **0 deltas bloqueantes**. NO reemplaza SQ por SO, NO altera depósitos ni descuentos.

**Autenticación certificada** contra fake SL con 7 variantes: login OK, login 500 ambiguous retriable, credenciales inválidas 401 no-retriable, pre-check NumAtCard match, session expiration + relogin, timeout POST + pre-check en retry, POST 500 ambiguous. Credenciales productivas NO copiadas.

**Idempotencia + concurrencia:** NumAtCard derivado deterministicamente del idempotencyKey. UNIQUE constraints en outbox (`[PG-6]`). Multi-worker safe vía `FOR UPDATE SKIP LOCKED` (`[PG-2]`: 10 rows + 2 workers → 0 duplicados). Recovery inflight huérfano vía TTL (`[PG-3]`). Reconciliación GET pre-POST (`[9h]`). Persistencia DocNum via PG-5 fix. **ASSUMPTION_TO_VERIFY**: SAP real NO garantiza UNIQUE sobre NumAtCard (fake sí lo hace); mitigado por pre-check + SKIP LOCKED pero gap residual si dos workers compiten con TTL expirado antes de que el primer POST retorne. Pendiente: `claim_token UUID` para fencing fuerte.

**Inventario sincronizaciones (R23 §6.4):** 18 Cloud Functions scheduled catalogadas. 8 lectoras SAP (syncSap{Invoices,Orders,Payments,CatalogStock,DocTotals,QuotationClosures}, syncInvoicesBqIncrementalCF, checkSapSlHealthCF), 10 app-only. **Ninguna CF escribe a SAP**; las escrituras ocurren vía trigger `onPedidoConfirmedSendToSap` (no scheduled) que invoca el escritor legacy. `autoConfirmPendingPedidosCF` (every 2 min) alimenta ese trigger. NO se propone cambiar frecuencias ni desactivar nada.

**Modo sombra:** `SAP_ADAPTER_ENABLED=false` → adapter devuelve `ambiguous` sin tocar HTTP, outbox queda ambiguous persistente. Patrón alineado con el shadow mode de `syncSapInvoicesToApp` (`app_config/sap_sync_state.mode='shadow'`). Kill switch mantenido OFF durante todo el frente.

**Handoff ensayado:** procedimiento de 8 pasos (drenaje → suspensión → reconciliación → transferencia → monitoreo → rollback) con 6 tests sintéticos en `sap-r23-handoff-rehearsal.behavior.test.ts`. **6/6 PASS**: [H1] drenaje, [H2] suspensión, [H3] reconciliación duplicate, [H4] fencing TTL, [H5] prevención doble escritor, [H6] rollback.

## Gates

- `sap-9-scenarios-pg.behavior.test.ts`: 30 pass / 0 fail.
- `sap-r23-handoff-rehearsal.behavior.test.ts`: 6 pass / 0 fail.
- `pnpm --filter @shimano/db build`: OK.

## Restricciones honradas

- NO se tocó `functions/core/auto-send-sap-core.js`.
- NO se activó `SAP_ADAPTER_ENABLED`.
- NO se hizo POST real contra SAP.
- NO se copiaron credenciales productivas.
- NO se migraron funciones productivas.
- Pre-push habilitado; sin `--admin`, `--no-verify`, force-push.

## Requiere autorización humana para avanzar al handoff productivo

1. Implementar `claim_token UUID` + migración `033_sap_outbox_claim_token.sql` para fencing fuerte.
2. Añadir guard de suspensión en el trigger `onPedidoConfirmedSendToSap` (sin tocar el core legacy).
3. Coordinar pausa de `autoConfirmPendingPedidosCF` durante la ventana (ya existe kill switch `app_config/auto_confirm.enabled`).
4. Completar la construcción del payload legacy completo (DocDate/Comments/DiscountPercent/Series/U_TipoGasto) en el enqueuer antes de encender `SAP_ADAPTER_ENABLED=true` en producción.

## Entregables

- `R23_FRENTE_B_REVALIDACION_9_PG.md` (revalidación + fix PG-5 runtime).
- `R23_FRENTE_B_CONTRATO_VERIFICADO.md` (grid payload vs legacy).
- `R23_FRENTE_B_SINCRONIZACIONES_INVENTARIO.md` (18 CFs).
- `R23_FRENTE_B_HANDOFF_ENSAYO.md` (procedimiento + 6 fases).
- Este consolidado.
- Código: fix PG-5 runtime en `packages/db/src/client.ts`; test nuevo `sap-r23-handoff-rehearsal.behavior.test.ts`.
