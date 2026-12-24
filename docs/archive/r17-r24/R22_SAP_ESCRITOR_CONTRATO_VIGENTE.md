# R22 Frente A — Contrato del escritor SAP productivo (vigente)

**Fecha**: 2026-12-02
**Reemplaza**: `R21_SAP_ESCRITOR_CONTRATO.md` (el R21 declaraba `/Orders` como
contrato del adapter, lo cual **divergia** del escritor productivo vigente que
usa `/Quotations`).

> Restricciones R22: NO conectar a SAP real; NO modificar
> `functions/core/auto-send-sap-core.js`; kill switch adapter default OFF.

---

## 1. Escritor productivo UNICO

```
functions/core/auto-send-sap-core.js:1115
```

Es el **unico** path que escribe a SAP Service Layer desde productivo.
Usa el cliente compartido `functions/core/sap-sl-client.js`.

Otros archivos que tocan SAP SL en productivo **solo leen** (GET):

| Archivo | Operacion | Endpoint |
|---------|-----------|----------|
| `functions/core/auto-send-sap-core.js:1115` | **POST Sales Quotation** | `POST /b1s/v1/Quotations` |
| `functions/core/auto-send-sap-core.js:671` | Pre-check idempotencia | `GET /b1s/v1/Quotations?$filter=NumAtCard eq '<id>'` |
| `functions/core/sync-sap-quotation-closures-core.js` | lectura | `GET /b1s/v1/Orders` |
| `functions/core/sync-sap-orders-core.js` | lectura | `GET /b1s/v1/Orders` |
| `functions/core/sync-sap-doc-totals-core.js` | lectura | `GET /b1s/v1/Orders` |
| `functions/core/invoice-sync-core.js:137` | lectura | `GET /b1s/v1/Orders(id)` |

## 2. Contrato de /b1s/v1/Quotations

### 2.1 Autenticacion (session-based)

El cliente ejecuta **`sapLogin`** -> cookie `B1SESSION`:

```http
POST /b1s/v1/Login
Content-Type: application/json

{ "CompanyDB": "<db>", "UserName": "<u>", "Password": "<p>" }
```

Respuesta:
```
Set-Cookie: B1SESSION=<token>; HttpOnly; Path=/
```

Las requests posteriores envian:
```
Cookie: B1SESSION=<token>
```

Al expirar (401), re-login + reintentar. El adapter R22 implementa 1 retry
automatico post-401.

### 2.2 Idempotencia (NumAtCard, no header)

El canal de idempotencia es el campo **`NumAtCard`** del cuerpo del POST.
Convencion: `NumAtCard = <pedidoId Firestore>` (equivale al `idempotency_key`
del outbox nuevo).

Pre-check antes de POST (`auto-send-sap-core.js:671`):
```http
GET /b1s/v1/Quotations?$filter=NumAtCard eq '<key>'&$select=DocEntry,DocNum,NumAtCard&$top=1
Cookie: B1SESSION=<token>
```

Si existe match -> devolver `DocEntry/DocNum` sin re-POST (semantica `duplicate`).

NO se envia header `U-IDempotencyKey`. (R21 lo asumia; R22 lo retira
definitivamente del adapter nuevo.)

### 2.3 Payload (shape legacy exacta)

Match literal de `auto-send-sap-core.js:306-320`:

```json
{
  "CardCode": "C001234",
  "SalesPersonCode": 14,
  "DocumentLines": [
    {
      "ItemCode": "SKU-ABC",
      "Quantity": 2,
      "WarehouseCode": "11",
      "Price": 100.00,
      "DiscountPercent": 0,
      "UoMEntry": 1,
      "LineNum": 0
    }
  ],
  "U_AppOrderId": "<pedidoId>",
  "U_AppBatchId": "<batchId>|null",
  "U_AppOrigen": "crm",
  "NumAtCard": "<pedidoId>"
}
```

Campos criticos:
- `CardCode`: cliente SAP (obligatorio, no vacio).
- `DocumentLines`: >= 1 linea con `ItemCode`, `Quantity > 0`, `WarehouseCode`.
- `NumAtCard`: idempotencia, OBLIGATORIO.
- `WarehouseCode`: default `'11'` (Shimano prod).
- `U_App*`: campos personalizados para trazabilidad app -> SAP.

### 2.4 Timeout

- Legacy (`sap-sl-client.js:44`): 90s via `AbortSignal.timeout`.
- Adapter R22: default 30s (conservador en modern path).

### 2.5 Respuesta OK

```json
{
  "DocEntry": 12345,
  "DocNum": 500123,
  "NumAtCard": "<pedidoId>",
  "CardCode": "C001234",
  ...
}
```

Status 201 (Created). El adapter extrae `DocNum` para persistir en
`sap_outbox.sap_doc_num`.

## 3. Adapter R22 (modern) — mismo contrato

`modern/apps/api/src/sap/adapter-real.ts` reproduce este contrato:

| Legacy | Adapter R22 |
|--------|-------------|
| `sapLogin()` en `sap-sl-client.js` | `doLogin()` inline + `extractB1Session()` |
| GET pre-check NumAtCard | `preCheckNumAtCard()` |
| POST /Quotations con cookie | `doQuotationPost()` con `Cookie: B1SESSION=...` |
| Re-login al vencer | retry 401 + `sessionExpiredReloginCount++` |
| `NumAtCard = pedidoId` | `NumAtCard = idempotencyKey` (equivalente) |

**NO sobreescribe el escritor productivo**. Es un path alternativo que:
- Se habilita solo con `SAP_ADAPTER_ENABLED=true` + `SAP_ADAPTER_MODE=real`.
- Default: kill switch OFF, modo mock.
- Permite certificar en CI con fake-sap-sl sin tocar produccion.

## 4. NO transformacion a Sales Order

Las confirmaciones CRM se graban como **Sales Quotation (SQ)** en SAP.
Nunca se transforman automaticamente a Sales Order (SO) por el adapter.
El proceso de conversion SQ -> SO es manual en SAP Business One (operacion
de administracion SAP) o via sync en `sync-sap-quotation-closures-core.js`
(que lee los Orders creados en SAP y reconcilia).

## 5. Deploys y futuros

- Deploy adapter R22: **PROHIBIDO** sin:
  - UAT con fake-sap-sl validando 10+ escenarios.
  - Kill switch ON por un periodo de observacion con el escritor legacy
    en paralelo y sin acknowledges del adapter R22.
  - Mariano + Pablo (admin SAP) aprobando el cutover.
- El escritor legacy (`auto-send-sap-core.js`) sigue siendo la fuente de
  verdad hasta el cutover.

## 6. Ver tambien

- `R22_FRENTE_A_SAP_1570_DESBLOQUEADO.md` — informe de desbloqueo PR #1570.
- `modern/apps/api/__tests__/behavior/sap-9-scenarios-pg.behavior.test.ts` —
  30 escenarios cert PG + fake SL.
- `modern/apps/api/__tests__/behavior/fixtures/fake-sap-sl.ts` — simulador SL.
