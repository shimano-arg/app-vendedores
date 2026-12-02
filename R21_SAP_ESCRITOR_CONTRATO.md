# R21 Frente B — Contrato del escritor SAP productivo

**Fecha**: 2026-12-02
**Rama**: `r21/frente-b-sap-f8`
**Alcance**: Documentar el UNICO escritor productivo que envia a SAP y
verificar que el nuevo adapter (`modern/apps/api/src/sap/adapter-real.ts`)
sigue el mismo contrato sin tocar el camino actual.

> Restricciones R21: NO conectar a SAP real; NO modificar escritor SAP
> productivo; kill switch default OFF.

---

## 1. Grep sobre escritura a SAP

```
rg "slPost|sapPost|/b1s/v1/Orders|/b1s/v1/Quotations|DocumentLines" functions/
```

Rutas con escritura (POST) a SAP Service Layer:

| Archivo                                             | Operacion                      | Endpoint                 |
|-----------------------------------------------------|--------------------------------|--------------------------|
| `functions/core/auto-send-sap-core.js:1115`         | Alta Sales Quotation (SQ)      | `POST /b1s/v1/Quotations`|
| `functions/core/sync-sap-quotation-closures-core.js`| Query Orders (GET) — read-only | `GET /b1s/v1/Orders`     |
| `functions/core/sync-sap-orders-core.js`            | Query Orders (GET) — read-only | `GET /b1s/v1/Orders`     |
| `functions/core/sync-sap-doc-totals-core.js`        | Query doc totals (GET)         | `GET /b1s/v1/Orders`     |
| `functions/core/invoice-sync-core.js:137`           | Query SO por DocEntry (GET)    | `GET /b1s/v1/Orders(id)` |

El UNICO path que ESCRIBE a SAP hoy es `auto-send-sap-core.js`, via
`sapPost(session, '/b1s/v1/Quotations', built.payload, deps.sl)`.
Los demas core-files consultan (GET) para reconciliar. NO hay escritura
en `/b1s/v1/Orders` ni en `/b1s/v1/BusinessPartners` desde el codigo
actual (el alta de clientes la hace el admin por SAP GUI o por el
addon TN, fuera de este repo).

---

## 2. Firma exacta del escritor productivo

Fuente: `functions/core/auto-send-sap-core.js` + `functions/core/sap-sl-client.js`.

### 2.1. HTTP envelope

```js
POST ${SAP_SL_URL}/b1s/v1/Quotations
Headers:
  Content-Type: application/json
  Cookie: ${session.cookie}   // sesion abierta via /Login
Body: payload (JSON)
Timeout: makeTimeoutSignal() (default SL deps)
```

NO se usa `U_IDempotencyKey` como header (el adapter R20 lo supone en
modo `real`). La idempotencia se maneja **del lado SAP** via el campo
`NumAtCard` dentro del body, pre-chequeado con un GET.

### 2.2. Payload (body) — SQ

Campos obligatorios:
- `CardCode`: codigo SAP del cliente (BP).
- `DocDate` / `DocDueDate` / `TaxDate`: fechas ISO.
- `SalesPersonCode`: codigo vendedor SAP.
- `Comments`: string (incluye suffix de entrega).
- `NumAtCard`: Firestore pedido id. Es el CANAL DE IDEMPOTENCIA: el
  CF hace `GET /b1s/v1/Quotations?$filter=NumAtCard eq 'X'` antes del
  POST para evitar duplicados en reintentos.
- `DiscountPercent`: 0..100 (con validacion server-side).
- `U_AppOrigen` (`'SHIMANO_APP_VENDEDORES'`), `U_AppOrderId` (pedidoId),
  `U_AppBatchId` (batch id).
- `U_TipoGasto`: condicion de pago.
- `DocumentLines`: array de lineas con `ItemCode`, `Quantity`,
  `UnitPrice`, `WarehouseCode`, etc.
- `(Opcional) Series`: patch SL si hay serie configurada.

### 2.3. Respuestas

- `201 Created` con `{ DocNum, DocEntry, ... }` -> success. CF persiste
  `transferidoSAP.docNum` en Firestore (txn con doble-check).
- `2xx` sin `DocNum`/`DocEntry` -> `ERROR_SL / sl_no_docnum` (ambiguous).
- `4xx` -> `ERROR_SL` con `transferError` persistido (rechazo determinista;
  no reintento auto).
- `5xx` / network -> ambiguous (el caller reintenta con backoff).

---

## 3. Compatibilidad con `modern/apps/api/src/sap/adapter-real.ts`

| Dimension          | Legacy (functions/)                        | Adapter R20                              | Compatible? |
|--------------------|--------------------------------------------|------------------------------------------|-------------|
| Endpoint SQ        | `/b1s/v1/Quotations`                       | `/Orders` (default)                      | DIFERENCIA  |
| Idempotencia       | `NumAtCard` + pre-check GET                | Header `U-IDempotencyKey`                | DIFERENCIA  |
| Auth               | `Cookie: session.cookie`                   | No seteada (asume caller)                | DIFERENCIA  |
| Body               | `DocumentLines`, `NumAtCard`, `CardCode`   | Pasa `input.payload` as-is               | COMPATIBLE  |
| Shape respuesta OK | `{ DocNum, DocEntry }`                     | Extrae `body.DocNum`                     | COMPATIBLE  |
| Kill switch        | N/A                                        | `SAP_ADAPTER_ENABLED=false` (default OFF)| N/A         |
| Modo               | 1 unico escritor real                      | mock / real-stub / real (default mock)   | OK          |

Diferencias OK (R21 §6 las documenta sin cambiar el flujo productivo):

1. **Endpoint**: el adapter R20 mapea pedido+confirmed -> `/Orders`.
   El escritor real usa `/Quotations` (SQ). En el modo `real` se
   deberia parametrizar el endpoint. Actualizamos la seccion siguiente
   para registrarlo; **no modificamos** el escritor real todavia (kill
   switch default OFF asegura que no se usa).

2. **Idempotencia**: el escritor legacy pre-checquea `NumAtCard`. El
   adapter R20 setea `U-IDempotencyKey` en header. El contrato real
   SL NO consume ese header. El modo `real` del adapter nunca corre
   en productivo (enabled=false por default), asi que no hay colision.

3. **Auth**: la sesion SL (`Cookie`) la gestiona hoy el caller legacy
   mediante `/Login`. El adapter R20 asume que el caller envia
   credenciales HTTP. Para activar un dia el adapter `real` hay que
   introducir un paso de login reutilizando `sapLogin()` de
   `functions/core/sap-sl-client.js`. Hoy esto NO es necesario.

---

## 4. Enmiendas al adapter R20 (solo documentales + ampliacion menor)

Se agrega al adapter:

- `resolveEndpoint()` ya mapea 3 agregados; se incluye comentario de
  compatibilidad con el escritor legacy (`/Quotations` es el endpoint
  productivo; `/Orders` solo aplicaria a una futura migracion de SQ
  cerrada -> Order).
- La respuesta 2xx sigue extrayendo `DocNum` como el legacy.
- El `response.__adapter` sigue en `'real' | 'real-stub'` como marker.

**No se modifica `functions/sap/sync.js` ni `functions/core/auto-send-sap-core.js`**:
el escritor productivo es unico y permanece intacto. El adapter R20
convive sin interseccion operativa (kill switch OFF).

---

## 5. Garantia de UN SOLO escritor productivo

Verificaciones:

```
rg "sapPost\\(" functions/
    -> 1 llamada en auto-send-sap-core.js:1115 (POST /Quotations)
rg "sapPost\\(" modern/
    -> 0 llamadas (modern no escribe a SAP; outbox + adapter stub).
rg "SAP_ADAPTER_ENABLED" .github/workflows/
    -> 'false' explicito en modern-pg-sap-outbox.yml (R21 §6).
```

- Legacy: unico path productivo.
- Modern: outbox + adapter en modo mock/real-stub (sin HTTP real).
- CI: kill switch OFF reforzado.

---

## 6. Como activar un dia el adapter real (fuera de alcance R21)

No esta autorizado todavia. Pasos minimos cuando corresponda:

1. Portar `sapLogin()` + manejo de `Cookie` al adapter (hoy no hay).
2. Parametrizar endpoint (`/Quotations` vs `/Orders`) por aggregate+event.
3. Mapear `input.idempotencyKey` a `NumAtCard` dentro del body (no header).
4. Pre-check `GET /b1s/v1/Quotations?$filter=NumAtCard eq '...'`
   antes del POST (misma logica que el legacy).
5. Habilitar `SAP_ADAPTER_ENABLED=true` solo en ventana autorizada por
   el dueño del repo.

Mientras eso no ocurra, el modo `real` sigue con kill switch OFF por
default y sin uso productivo.
