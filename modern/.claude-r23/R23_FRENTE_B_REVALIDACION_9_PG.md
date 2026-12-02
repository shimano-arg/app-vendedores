# R23 Frente B — Revalidación 9 escenarios PostgreSQL

**Baseline:** `origin/main@4414a4bd` (R22 PR #1580 mergeado + 3 fixes legacy).
**Rama:** `r23/frente-b-sap-handoff-cert`.
**Fecha:** 2026-12-02.

## 1. Entorno

- `modern/apps/api` + `modern/packages/db`, Vitest 3.2.7, Node 22.x (Windows).
- `pnpm install --filter @shimano/api` para resolver `embedded-postgres@16.16.0-beta.19`.
- SAP real NO tocado. Todo contra fake SL (`apps/api/__tests__/behavior/fixtures/fake-sap-sl.ts`).
- `SAP_ADAPTER_ENABLED` NO fue activado en ningún test; los escenarios "real" usan `enabled: true` al constructor del adapter, no por env. El kill switch default-OFF se verifica en `[9]` y `[9b]`.

## 2. Comando de certificación

```
REQUIRE_PG=1 pnpm --filter @shimano/api test -- \
  __tests__/behavior/sap-9-scenarios-pg.behavior.test.ts --reporter=verbose
```

## 3. Resultado consolidado

| Modo | Tests | PASS | FAIL | SKIP |
|---|---|---|---|---|
| Fixture (siempre) | 21 | 21 | 0 | 0 |
| PG (REQUIRE_PG=1) | 9 | 9 | 0 | 0 |
| **Total** | **30** | **30** | **0** | **0** |

Duración ≈ 28-50 s por corrida (incluye bootstrap embedded-postgres + migrations). Sin flake en 3 corridas consecutivas.

## 4. Mapeo 9 escenarios R23 §6 vs tests

| # | Escenario R23 | Test cubriente | Observación |
|---|---|---|---|
| 1 | Happy path POST /Quotations | `[PG-8]` + fixture `[9e]` | DocNum devuelto, idempotency_key persistido. |
| 2 | Idempotencia NumAtCard duplicado | `[PG-6]` + `[PG-8]` + fixture `[9h]` | Pre-check hace match, 0 POST, `duplicate:true`. |
| 3 | Session expiration + relogin | fixture `[9i]` | `fake.expireAllSessions()` → 401 → re-Login; `sessionExpiredReloginCount>=1`. |
| 4 | Timeout upstream | fixture `[9j]` | `requestTimeoutMs=100` + `ambiguous_but_created delayMs=500` → ambiguous → retry → pre-check match → duplicate, sin re-POST. |
| 5 | HTTP 401 forzando relogin | fixture `[9g]` (cred inválida 401 duro no-retriable) + `[9i]` (cookie vieja → relogin OK) | 2 semánticas distintas de 401. |
| 6 | HTTP 500 + outbox state preserved | fixture `[9f]` (login 500) + `[9m]` (POST 500) + `[PG-4]` + `[PG-7]` | 5xx marca ambiguous, worker guarda `next_retry_at`, `attempts++`. `[PG-7]` prueba backoff 3× → failed terminal. |
| 7 | Ambiguous created | fixture `[9j]` | `fake.quotationsCreated==1` + `quotationsPostCount==1`. Pre-check detecta y guarda sin duplicar. |
| 8 | Concurrent workers | `[PG-2]` | 2 workers `Promise.all`, 10 rows, `FOR UPDATE SKIP LOCKED` → 0 duplicados. |
| 9 | Recovery inflight | `[PG-3]` + fixture `[3]` | `state='sent' updated_at` viejo (via `ALTER TABLE ... DISABLE TRIGGER trg_sap_outbox_updated_at` session-local) → re-claim, `recovered>=1`. |

Todos los 9 escenarios R23 §6 cubiertos; 30 tests PASS sobre el SHA actual.

## 5. Fix PG-5 — aplicabilidad al runtime (R23 §6.3)

### 5.1 Diagnóstico

El test `sap-9-scenarios-pg.behavior.test.ts:40` instala:

```ts
pg.types.setTypeParser(20, (v: string) => parseInt(v, 10));
```

OID 20 = `int8`/`BIGINT`. Sin el parser, `node-postgres` devuelve BIGINT como string (preserva precisión > 2^53).

Antes del fix R23, el parser **solo** estaba en el test. En producción `sap_doc_num` vendría como string. `rowToRecord` (en `sap-outbox.repository.ts` y en `sap-outbox-worker.ts:384-426`) hace pass-through sin cast → `SapOutboxRecord.sapDocNum` declarado `number | null` pero runtime llegaría `string`, silent drift.

Consumidores afectados: Kysely `.where('sap_doc_num', '=', sapDocNum)`, downstream Firestore writes, JSON serialize, equalities en `onSapResponse`.

### 5.2 Fix aplicado (final)

Primer intento en `packages/db/src/client.ts` (side-effect global) fue revertido — razonable no imponer side-effect en el paquete compartido.

Fix final en `apps/api/src/index.ts` (entrypoint del servicio, scoped):

```ts
import pg from 'pg';
// ...
pg.types.setTypeParser(20, (v: string) => parseInt(v, 10));
```

Es el lugar correcto: el entrypoint del servicio API es el único consumidor consciente de `sap_doc_num` (via outbox worker). Scripts migrate, jobs CLI y otros consumidores de `@shimano/db` no se ven afectados — si en el futuro necesitan el parser, lo instalan ellos.

Precisión: DocNum SAP << 2^31, `parseInt` seguro.

### 5.3 Verificación post-fix

```
pnpm --filter @shimano/api typecheck           # OK
REQUIRE_PG=1 pnpm --filter @shimano/api test -- sap-9-scenarios-pg --reporter=dot
# Test Files 1 passed · Tests 30 passed
```

Build limpio. 30/30 pass. Full test suite API: 69 files / 885 pass + 11 skip / 0 fail.

## 6. Restricciones honradas

- NO se tocó `functions/core/auto-send-sap-core.js`.
- NO se activó `SAP_ADAPTER_ENABLED`.
- NO se hizo POST real contra SAP.
- NO se migraron funciones productivas.
- Pre-push habilitado; sin `--admin`, `--no-verify`, force-push.
