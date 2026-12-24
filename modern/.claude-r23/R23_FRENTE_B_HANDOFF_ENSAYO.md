# R23 Frente B — Procedimiento de handoff del escritor SAP, ensayado

**Scope:** R23 §6.6 — Diseñar y ensayar el handoff del escritor SAP desde `functions/core/auto-send-sap-core.js` (legacy) hacia `modern/apps/api` (adapter real + outbox worker), con datos sintéticos + fake SL. **NO** toca SAP real, **NO** toca el escritor productivo, **NO** activa `SAP_ADAPTER_ENABLED`.

**Fecha:** 2026-12-02.
**Test file:** `modern/apps/api/__tests__/behavior/sap-r23-handoff-rehearsal.behavior.test.ts`.
**Resultado:** 6/6 PASS.

## 1. Modelo operacional

### 1.1 Estado inicial
- Escritor productivo: `auto-send-sap-core.js` (legacy).
- Adapter moderno: deshabilitado (`SAP_ADAPTER_ENABLED=false`).
- Outbox `sap_outbox`: puede existir pero sus filas quedan `ambiguous` eternas (worker nunca llama HTTP real).

### 1.2 Estado objetivo
- Escritor productivo: suspendido (o co-existente con rollback trivial).
- Adapter moderno: habilitado, único POST a SAP.
- Outbox: consumido por worker Kysely con SKIP LOCKED.

### 1.3 Invariante crítico

**En ningún momento ambos escritores pueden procesar el mismo `idempotencyKey` simultáneamente** porque SAP SL **no** garantiza UNIQUE sobre `NumAtCard`. Dos POST en ventana sub-segundo pueden crear 2 SQs. Mitigación requerida: **ventana de drenaje + suspensión** antes de habilitar el moderno.

## 2. Pasos del procedimiento

| Paso | Descripción | Verificación en ensayo |
|---|---|---|
| 1 | **Drenaje**: esperar que todos los pedidos `stage='confirmed'` sin `transferidoSAP.docEntry` tengan SQ en SAP. | `[H1]`: outbox con 5 pending, 1 tick → 5 acknowledged, 0 restantes. |
| 2 | **Suspensión escritor legacy**: setear flag `auto_send_sap.suspended=true` (hipotético — NO implementado aquí, requiere autorización). | NO ensayado (requiere flag productivo). |
| 3 | **Suspensión escritor moderno**: `SAP_ADAPTER_ENABLED=false`. | `[H2]`: adapter enabled=false, 1 pending → ambiguous, fake SL 0 requests. |
| 4 | **Reconciliación pre-check**: barrer outbox ambiguous (adapter habilitado). Pre-check NumAtCard detecta SQs ya creadas por legacy en 1-2. | `[H3]`: ambiguous_but_created → 2° tick → pre-check match → duplicate, 0 POST, 1 acknowledged. |
| 5 | **Transferencia ownership**: habilitar `SAP_ADAPTER_ENABLED=true`, confirmar legacy no se dispara. | NO ensayado completamente (requiere flag). |
| 6 | **Fencing**: si worker moderno crashea con fila en `state='sent'`, otro retoma tras `inflightTtlMs` (5 min). | `[H4]`: fila `sent` viejo, worker B tick → claim + acknowledge OK. |
| 7 | **Prevención doble escritor**: durante ventana crítica (2-4), ambos escritores OFF. | `[H5]`: 10 enqueues, adapter OFF, 10 ambiguous, 0 SAP calls. |
| 8 | **Rollback**: si falla cualquier paso, re-habilitar legacy + mantener moderno OFF. Outbox queda ambiguous pero sin duplicates. | `[H6]`: pre-RB 2 acked, post-RB 1 ambiguous eternamente, fake SL no recibe nuevo. |

## 3. Diseño técnico del fencing

### 3.1 Identificación de worker

Cada worker se identifica por un `workerId` autogenerado (`createSapOutboxWorker` línea 111) o inyectado por el caller. Queda en `SapOutboxTickResult.workerId` para audit, pero **NO se persiste** en la fila `sap_outbox` (gap: ver §5.1).

### 3.2 Fencing vía TTL + state

- Fila `state='sent' + updated_at < NOW() - inflightTtlMs` ⇒ huérfana ⇒ re-claimable.
- Fila `state='sent' + updated_at >= cutoff` ⇒ worker vivo, no se toca.
- `FOR UPDATE SKIP LOCKED` garantiza que si dos workers compiten por la misma fila huérfana, solo uno gana.

### 3.3 Claim token (NO implementado — ASSUMPTION_TO_VERIFY)

R23 §6.3 pide "fencing (claim_token para detectar workers zombies)". Diseño actual usa TTL + row lock. Equivalente cuando `inflightTtlMs > tiempo_máximo_POST + margen`, pero **falla** si:

1. Worker A hace claim `attempts=1`, inicia POST.
2. POST tarda 10 min (red lenta).
3. Worker B ve `updated_at > 5 min` ⇒ re-claim `attempts=2`.
4. Worker A completa POST ⇒ `markAcknowledged(id, docNum_A)`.
5. Worker B completa POST ⇒ `markAcknowledged(id, docNum_B)`.
6. **Doble SQ en SAP**.

**Mitigación parcial**: pre-check `NumAtCard` del Worker B detecta la SQ de A y devuelve `duplicate`. Pero la ventana entre "A hace POST exitoso" y "A llama markAcknowledged" es vulnerable.

**Recomendación §5.1**: implementar claim_token antes de prod.

## 4. Orden operacional sugerido (NO ejecutado en este frente)

```
T0: Drenaje. Esperar queue_depth(outbox) == 0 AND pedidos sin docEntry == 0.
T1: Setear app_config/auto_send_sap.suspended = true (requiere humano).
T2: Verificar 2-3 min sin nuevos pedidos (puede haber encolados de últimos milis).
T3: Setear SAP_ADAPTER_ENABLED=true (env var Cloud Run moderno).
T4: Arrancar worker moderno (cron o Scheduler).
T5: Monitorear 1h: mode='real' ok rate >= 99%, pre_check_matches_rate stable.
T6: Confirmar handoff.

Rollback (en cualquier T1-T5):
R1: SAP_ADAPTER_ENABLED=false
R2: Setear app_config/auto_send_sap.suspended = false
R3: Legacy procesa pendientes. Outbox moderno queda ambiguous (sin perjuicio).
```

## 5. Gaps conocidos (requieren autorización humana)

### 5.1 Claim token para fencing fuerte

Diseño:
- Añadir columna `claim_token UUID` a `sap_outbox`.
- `claimBatchPg` genera `token = randomUUID()` y `UPDATE ... SET state='sent', claim_token=token, claimed_by=workerId`.
- `markAcknowledged` exige `WHERE id = ... AND claim_token = ...` — si rowCount=0, worker perdió claim (zombie), no marca acknowledge.
- Recovery TTL descarta silenciosamente token viejo.

**Requiere**: migración `033_sap_outbox_claim_token.sql`, cambio en worker + repo.

### 5.2 Feature flag legacy

- `app_config/auto_send_sap.suspended` no existe.
- Requiere modificar `onPedidoConfirmedSendToSap` (trigger), NO el core legacy.
- **PROHIBIDO en R23 §11**: NO tocar escritor productivo. Pero el trigger es "wrapper" del core; añadir guard allí es técnicamente distinto.

**Requiere**: autorización explícita de Mariano.

### 5.3 Sincronización `autoConfirmPendingPedidosCF` durante ventana

- Cada 2 min marca pedidos `confirmed` → dispara trigger escritor.
- Durante ventana (T1-T4), seguiría empujando.
- Alternativas:
  - `gcloud scheduler jobs pause` (requiere autorización).
  - `app_config/auto_confirm.enabled=false` (kill switch ya existe en línea 2792).

## 6. Evidencia

```
pnpm --filter @shimano/api test -- __tests__/behavior/sap-r23-handoff-rehearsal.behavior.test.ts
Test Files  1 passed (1)
     Tests  6 passed (6)
  Duration  6.52 s
```

- `[H1]` Drenaje → PASS
- `[H2]` Suspensión → PASS
- `[H3]` Reconciliación → PASS
- `[H4]` Fencing TTL → PASS
- `[H5]` Prevención doble escritor → PASS
- `[H6]` Rollback → PASS

## 7. Veredicto

- Procedimiento ensayado con éxito para el adapter moderno + outbox.
- 3 gaps documentados requieren autorización humana.
- NO se puede ejecutar handoff productivo sin cerrar los 3 gaps.
- Adapter moderno probó ser **más conservador** que el legacy (pre-check adicional antes de cada POST).
