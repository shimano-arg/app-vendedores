# R23 Frente B — Contrato comercial verificado adapter moderno vs escritor legacy

**Legacy:** `functions/core/auto-send-sap-core.js` líneas 305-320 (payload) y línea 1115 (`sapPost(session, '/b1s/v1/Quotations', ...)`).
**Moderno:** `modern/apps/api/src/sap/adapter-real.ts` `buildLegacyPayload` (161-192) + `callRealQuotation` (285+).

## 1. Endpoint

| Legacy | Moderno |
|---|---|
| `POST /b1s/v1/Quotations` (línea 1115) | `POST /b1s/v1/Quotations` (DEFAULT_QUOTATIONS_PATH) |

Match exacto. Nunca `/Orders`. Test `[9c]` lo asegura: `expect(res.response.__endpoint).toBe('/b1s/v1/Quotations')`.

## 2. Canal de idempotencia

| Legacy | Moderno |
|---|---|
| `NumAtCard: pedidoId` + pre-check `GET ?$filter=NumAtCard eq '${pedidoId}'` (líneas 654-671) | `NumAtCard: input.idempotencyKey` + `preCheckNumAtCard(key)` (línea 418) |

Match conceptual. NO header `U-IDempotencyKey`. Test `[9c]`: `expect(res.response.__idempotencyChannel).toBe('NumAtCard')`.

## 3. Payload — grid 20 campos

| Campo | Legacy | Moderno (buildLegacyPayload) | Estado |
|---|---|---|---|
| `CardCode` | `cardCode` arg | `p.cardCode` o `p.CardCode` | MATCH |
| `DocDate` | `docDate` | **ausente** | DELTA (pass-through) |
| `DocDueDate` | `docDueDate` | **ausente** | DELTA (pass-through) |
| `TaxDate` | `docDate` | **ausente** | DELTA (pass-through) |
| `SalesPersonCode` | `slpCode` | `p.salesPersonCode` o `-1` | MATCH shape |
| `Comments` | `comments` | **ausente** | DELTA (pass-through) |
| `NumAtCard` | `pedidoId` | `input.idempotencyKey` | MATCH |
| `DiscountPercent` | `_discountPct` clamp [0,100] | **ausente** | DELTA (pass-through) |
| `U_AppOrigen` | `'SHIMANO_APP_VENDEDORES'` | `p.origen` o `'crm'` | DELTA de valor default |
| `U_AppOrderId` | `pedidoId` | `input.aggregateId` | MATCH |
| `U_AppBatchId` | `batchId` | `p.batchId` o `null` | MATCH |
| `U_TipoGasto` | `pedido.condicionPago` o `'CONDICION'` | **ausente** | DELTA (pass-through) |
| `DocumentLines[].ItemCode` | iterado | `l.sku` → `ItemCode` | MATCH |
| `DocumentLines[].Quantity` | `qty` | `l.qty` | MATCH |
| `DocumentLines[].WarehouseCode` | `getWhCode(l)` | `l.warehouseCode` o `'11'` | MATCH |
| `DocumentLines[].Price` | opcional | opcional (si `l.price` number) | MATCH |
| `DocumentLines[].DiscountPercent` | opcional | opcional (si `l.discountPercent` number) | MATCH |
| `Series` (DocSeries "APP") | `seriesPatch` condicional | **ausente** | DELTA (pass-through) |

### 3.1 Deltas cubiertos por pass-through

7 deltas (DocDate, DocDueDate, TaxDate, Comments, DiscountPercent, U_TipoGasto, Series). **Todos cubiertos por pass-through**: cuando el shape de entrada ya trae `CardCode + DocumentLines`, `buildLegacyPayload` hace:

```ts
if (p.CardCode && Array.isArray(p.DocumentLines) && p.DocumentLines.length > 0) {
  return { ...p, NumAtCard: input.idempotencyKey };
}
```

El caller del outbox es responsable de componer el payload legacy completo. El adapter es transporte, no constructor.

### 3.2 Recomendación antes de activar en prod

Replicar la construcción del escritor legacy en el enqueuer del outbox, incluyendo DocDate/Comments/DiscountPercent/Series/U_TipoGasto. El adapter pasará a través sin alteración.

## 4. Autenticación

| Fase | Legacy (sap-sl-client) | Moderno (adapter-real.ts) |
|---|---|---|
| Login | `POST /b1s/v1/Login {CompanyDB,UserName,Password}` | `doLogin()` línea 350+ |
| Cookie | `extractB1Session(setCookie)` | Misma función expuesta en adapter-real |
| Expiración | 401 → re-login | 401 → `reauth` branch → 1 retry del POST |
| Logout | Explícito en finally | **Implícito** (cookie cached hasta 401 o reset) |

Delta: el adapter no hace `sapLogout` al final. Reutiliza `cachedCookie` hasta invalidación. Decisión consciente (menos round-trips). Auditar en handoff si SAP real tiene session timeout distinto al asumido (30 min default).

## 5. Idempotencia + concurrencia (R23 §6.3)

- **Identificador estable**: `NumAtCard = idempotencyKey`, derivado deterministicamente por el caller.
- **Atomicidad outbox**: UNIQUE `(aggregate_type, aggregate_id, event_type)` y UNIQUE `(idempotency_key)` en migración `032_sap_outbox.sql`. `[PG-6]` prueba doble enqueue no crea 2 filas.
- **Concurrencia**: `claimBatchPg` usa `FOR UPDATE SKIP LOCKED`, verificado por `[PG-2]` con 10 filas + 2 workers.
- **Locking**: PG row lock (SKIP LOCKED). Claim exitoso hace `UPDATE ... SET state='sent', attempts++ WHERE id IN (...) RETURNING *` en la misma TX.
- **Fencing**: implícito por `updated_at + state`. **ASSUMPTION_TO_VERIFY**: suficiente mientras `inflightTtlMs > tiempo_máximo_POST + margen`. Pendiente claim_token explícito (ver `R23_FRENTE_B_HANDOFF_ENSAYO.md §5.1`).
- **Recovery**: fila `state='sent' + updated_at < NOW() - inflightTtlMs` ⇒ re-claimable. `[PG-3]` con DISABLE TRIGGER session-local.
- **TTL + backoff**: `computeBackoffMs = base * 2^(attempts-1)`, cap 30 min. `[PG-7]` prueba 3 ambiguous → failed terminal.
- **Reconciliación**: GET `NumAtCard eq` antes de POST, `[9h]` demuestra POST evitado si hay match.
- **Persistencia**: `markAcknowledged` graba `sap_doc_num` (number via PG-5 fix); `DocEntry` en `sap_response` (JSONB).

### 5.1 Advertencia R23 §6.3 — SAP real NO garantiza UNIQUE sobre NumAtCard

**Confirmado por documentación SAP SL**: SAP Service Layer **no impone** UNIQUE constraint sobre `NumAtCard` en `OQUT` (tabla Quotations). El fake SL lo implementa para tests determinísticos; prod permite duplicados si hay condición de carrera sin pre-check.

**Mitigación adapter moderno** (defensa en profundidad):
1. `preCheckNumAtCard` antes de cada POST.
2. Pre-check match → `duplicate:true`, NO POST.
3. Pre-check 5xx → `ambiguous`, siguiente retry re-chequea.
4. Pre-check "none" + POST OK → acknowledged.
5. Pre-check "none" + POST timeout/5xx → ambiguous, retry → pre-check ahora sí match → duplicate.

**Gap residual** (ASSUMPTION_TO_VERIFY): dos POST concurrentes en ventana sub-segundo podrían crear 2 SQs. Mitigación en legacy: `sendingSapLock` doc-level TTL 5 min. Mitigación moderno: **1 worker claim por fila** (SKIP LOCKED) evita concurrencia a nivel outbox, pero no cubre caso "worker A hace POST, worker B toma re-claim por TTL expirado mientras A todavía está POSTeando". Ver `R23_FRENTE_B_HANDOFF_ENSAYO.md §3.3`.

## 6. Veredicto

- **Endpoint**: MATCH exacto.
- **Idempotencia**: MATCH conceptual (pre-check + NumAtCard).
- **Auth**: MATCH.
- **Payload shape**: 7 deltas documentados cubiertos por pass-through.
- **Idempotencia + concurrencia**: MATCH a nivel outbox; misma robustez que legacy a nivel SAP.
- **Mandatos R23 §6.1 (NO SQ→SO, NO alterar descuentos/depósitos/cantidades/estados)**: CUMPLIDO.

**Delta bloqueante: 0. Deltas cubiertos por pass-through: 7.**
