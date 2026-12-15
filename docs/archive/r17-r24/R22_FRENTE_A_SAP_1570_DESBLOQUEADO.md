# R22 Frente A — SAP cert desbloqueada (PR #1570)

**Fecha**: 2026-12-02
**Rama**: `r22/frente-a-sap-1570-desbloqueado`
**Base**: `r21/frente-b-sap-f8` sobre `origin/main@e7871615`

> Restricciones R22: NO conectar a SAP real; NO modificar escritor productivo
> (`functions/core/auto-send-sap-core.js`); kill switch default OFF; NO
> `describe.skip` en certificacion.

---

## 1. Diagnostico de las 2 fallas R21

| Gate | Causa raiz |
|------|------------|
| **PG-3** inflight recovery | El trigger `BEFORE UPDATE trg_sap_outbox_updated_at` (migracion 032) pisa cualquier `updated_at` escrito desde la app con `NOW()`. El `UPDATE sap_outbox SET state='sent', updated_at=NOW()-INTERVAL '10 minutes'` quedaba, en la practica, con `updated_at=NOW()`. El worker nunca lo veia como huerfano. |
| **PG-5** respuesta tardia | `sap_doc_num BIGINT`. El driver `pg` devuelve BIGINT como `string` por default (evitar precision loss). `rows[0].sap_doc_num === '555999' !== 555999`. |

## 2. Fix PG-3

`modern/apps/api/__tests__/behavior/sap-9-scenarios-pg.behavior.test.ts` escenario PG-3:

```sql
ALTER TABLE sap_outbox DISABLE TRIGGER trg_sap_outbox_updated_at;
UPDATE sap_outbox SET state='sent', attempts=1,
  updated_at=NOW()-INTERVAL '10 minutes' WHERE idempotency_key='k-pg-recover';
ALTER TABLE sap_outbox ENABLE TRIGGER trg_sap_outbox_updated_at;
```

- El trigger en produccion es correcto (cualquier UPDATE debe tocar `updated_at`).
- La desactivacion es estrictamente para setup de test (simular un worker que
  dejo el record en `sent` hace 10 min).
- `attempts=1` simula el primer tick previo; al ser reclamado el worker
  incrementa a 2 y `rec.attempts > 1` activa `recovered++`.

## 3. Fix PG-5

`modern/apps/api/__tests__/behavior/sap-9-scenarios-pg.behavior.test.ts` top-level:

```ts
import pg from 'pg';
pg.types.setTypeParser(20, (v: string) => parseInt(v, 10));
```

- OID 20 = `int8`/`bigint`.
- Seguro porque `DocNum`/`DocEntry` SAP son < 2^53.
- Afecta el driver global: repo, worker y queries raw del test consistentemente
  devuelven `sap_doc_num: number`.
- El test valida `typeof rows[0]?.sap_doc_num === 'number'` ademas del valor.

## 4. Contrato SAP equivalente vigente

Reescribi `modern/apps/api/src/sap/adapter-real.ts` para preservar el contrato
del **escritor productivo UNICO** (`functions/core/auto-send-sap-core.js:1115`):

| Aspecto | Antes (R21 adapter) | Despues (R22 adapter) |
|---------|---------------------|------------------------|
| Endpoint | `POST /Orders` | `POST /b1s/v1/Quotations` (SQ) |
| Auth | header `U-IDempotencyKey` | Session cookie `B1SESSION` via `/b1s/v1/Login` |
| Canal idempotencia | header | `NumAtCard=<idempotencyKey>` en body |
| Pre-check | ninguno | `GET /Quotations?$filter=NumAtCard eq '<key>'` |
| Payload | opaco | shape legacy: `CardCode`, `SalesPersonCode`, `DocumentLines[{ItemCode, Quantity, WarehouseCode}]`, `U_AppOrderId`, `U_AppBatchId`, `U_AppOrigen`, `NumAtCard` |
| Re-login 401 | no | 1 retry post session expired |
| Timeout | `AbortController 30s` | `AbortController 30s` (legacy usa 90s en prod) |

Modos:
- `mock` -> delega al mock R18 (sin HTTP).
- `real-stub` -> valida shape legacy sin HTTP; introspection expone
  `__adapter: 'real-stub'`, `__endpoint: '/b1s/v1/Quotations'`,
  `__idempotencyChannel: 'NumAtCard'`.
- `real` -> HTTP via `fetchImpl` inyectable. Kill switch default OFF.

El escritor productivo sigue intacto. El adapter NO reemplaza `auto-send-sap-core.js`.

## 5. Fake SAP Service Layer

Nuevo fixture `modern/apps/api/__tests__/behavior/fixtures/fake-sap-sl.ts`:

- Fetch-compatible handler (no HTTP real, no puertos).
- Endpoints emulados:
  - `POST /b1s/v1/Login` -> valida creds + emite cookie `B1SESSION=<token>`;
    TTL configurable (default 30 min).
  - `POST /b1s/v1/Quotations` -> requiere cookie valida; valida
    `CardCode`/`NumAtCard`/`DocumentLines`; UNIQUE sobre `NumAtCard`
    (400 duplicate); emite `DocEntry`/`DocNum` auto-incremental.
  - `GET /b1s/v1/Quotations?$filter=NumAtCard eq '<k>'` -> lookup in-memory.
  - `POST /b1s/v1/Logout` -> 204.
- Modos degradados forzables por endpoint (`login`, `quotations_get`, `quotations_post`):
  `timeout`, `ambiguous_no_body`, `http_401`, `http_500`,
  `ambiguous_but_created` (SAP guarda la SQ pero el cliente ve timeout/body vacio).
- Introspeccion: `loginCount`, `quotationsPostCount`, `quotationsGetCount`,
  `quotationsCreated`, `createdByNumAtCard`, `activeCookies`.
- `expireAllSessions()` para simular TTL expiracion global.

## 6. Tests — 30/30 PASS

```
REQUIRE_PG=1 pnpm -C modern/apps/api vitest run \
  __tests__/behavior/sap-9-scenarios-pg.behavior.test.ts
```

Resultado: **30 pass / 0 fail / 0 skip** en 8.18s (EmbeddedPostgres 16.16 local).

| # | Escenario | Estado | Evidencia |
|---|-----------|--------|-----------|
| 1 | atomicidad enqueue dedupe | PASS | fixture + PG-1 (BEGIN/INSERT/ROLLBACK -> 0 filas) |
| 2 | 2 workers concurrentes claim disjunto | PASS | PG-2 (10 items, batchSize=5, Promise.all) |
| 3 | inflight recovery sent viejo | PASS | PG-3 fix trigger disabled + attempts=1 |
| 4 | ambiguous persiste sin reenvio | PASS | PG-4 (next_retry_at > NOW -> no claim) |
| 5 | onSapResponse by idempotency_key | PASS | PG-5 fix pg.types int8 -> number |
| 6 | reconciliacion UNIQUE | PASS | PG-6 (COUNT=1 tras doble enqueue) |
| 7 | backoff exp -> failed def | PASS | PG-7 (maxAttempts=3) |
| 8 | prevencion doble pedido | PASS | PG-8 (acknowledged no se re-encola) |
| 9 | kill switch standby | PASS | PG-9 (SAP_ADAPTER_ENABLED=false) |

Escenarios adicionales R22:
| # | Escenario | Estado |
|---|-----------|--------|
| 9c | real-stub emite Quotations+NumAtCard | PASS |
| 9e | fake SL: Login + POST SQ ok | PASS |
| 9f | fake SL: 500 en login -> ambiguous | PASS |
| 9g | fake SL: creds invalidas -> 401 error | PASS |
| 9h | fake SL: pre-check NumAtCard match -> duplicate OK sin re-POST | PASS |
| 9i | fake SL: session expired -> re-login auto + POST ok | PASS |
| 9j | fake SL: timeout en POST -> ambiguous + retry reconcilia por NumAtCard | PASS |
| 9k | buildLegacyPayload pass-through | PASS |
| 9l | extractB1Session parse Set-Cookie | PASS |
| 9m | fake SL: 500 en POST -> ambiguous retriable | PASS |

Full `apps/api` suite: **793 pass / 0 fail**.
Typecheck + lint clean.

## 7. REQUIRE_PG no silencioso

El test antes usaba `describePg = REQUIRE_PG ? describe : describe.skip`
(silencioso, podia reportar "9 OK" sin correr PG). R22 cambia:

```ts
if (REQUIRE_PG) {
  describe('PG mode', () => { /* 9 escenarios */ });
} else {
  describe('PG mode — SKIPPED', () => {
    it.skip('REQUIRE_PG != 1; cert PG se omite', () => {});
  });
}
```

Si `REQUIRE_PG=1` y embedded-postgres no esta disponible y no hay
`POSTGRES_HOST`/`TEST_DATABASE_URL`, el `beforeAll` **lanza explicitamente**
(no un warning).

## 8. Restricciones R22 respetadas

- Escritor productivo `functions/core/auto-send-sap-core.js` sin cambios.
- `SAP_ADAPTER_ENABLED` default OFF (env explicit `'true'` requerido).
- Modo `real` corre solo con `fetchImpl` inyectado (tests) o
  `SAP_ADAPTER_ENABLED=true` + baseUrl + creds en env (nunca default).
- Fake SAP SL: NO HTTP real, NO puertos, NO conexion a SAP productivo.
- No `--admin`, no `SKIP_PREPUSH`, no `--no-verify`.

## 9. Delta vs PR #1570 original

Commits R22 adicionales sobre `r21/frente-b-sap-f8`:
1. `modern/apps/api/src/sap/adapter-real.ts` — reescritura contrato /Quotations.
2. `modern/apps/api/__tests__/behavior/fixtures/fake-sap-sl.ts` — nuevo.
3. `modern/apps/api/__tests__/behavior/sap-9-scenarios-pg.behavior.test.ts` —
   PG-3 trigger-disable + PG-5 pg.types + REQUIRE_PG throw + 11 escenarios nuevos.
4. `modern/apps/api/__tests__/behavior/sap-outbox-real.behavior.test.ts` —
   test "lineas OK" ampliado con `cardCode` + asertos `__endpoint`/`__idempotencyChannel`.
5. `modern/apps/api/package.json` — devDep `embedded-postgres@16.16.0-beta.19`
   para que `beforeAll` auto-levante PG sin host externo.
6. `R22_SAP_ESCRITOR_CONTRATO_VIGENTE.md` — reemplaza el R21
   (que afirmaba `/Orders` como contrato del adapter, lo cual divergia del
   escritor productivo).

## 10. Comandos de verificacion

```bash
# Setup worktree + install deps
cd modern && pnpm install --frozen-lockfile

# Build packages
pnpm -r build

# 9/9 PG real
cd modern/apps/api
REQUIRE_PG=1 npx vitest run __tests__/behavior/sap-9-scenarios-pg.behavior.test.ts

# Full api suite
REQUIRE_PG=1 npx vitest run

# Typecheck + lint
npx tsc --noEmit
npx eslint "src/**/*.ts" "__tests__/**/*.ts"
```

Resultado esperado: **793 pass / 0 fail / 0 error**.
