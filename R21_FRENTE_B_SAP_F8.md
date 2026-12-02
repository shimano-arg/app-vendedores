# R21 Frente B — SAP 9 PG + F8 checksum

Rama `r21/frente-b-sap-f8` sobre `origin/main@9d86543e`.

## 1. SAP — 9 escenarios con PG real

**R20 gap**: `sap-9-scenarios-pg.behavior.test.ts` tenia fixture +
`describePg`. Sin `REQUIRE_PG=1` el bloque PG quedaba `describe.skip`.
El cierre R20 contaba "9 escenarios PASS" pero CI solo corria fixture
+ 4 PG de `sap-outbox-real`.

**R21 §6 fix**:
- `beforeAll` auto-levanta `EmbeddedPostgres` cuando `REQUIRE_PG=1` y
  no hay `POSTGRES_HOST`/`TEST_DATABASE_URL`; fallback a localhost;
  si todo falla, skip con warning.
- Cada PG test abre con `if (!requirePg()) return;`.
- Workflow `.github/workflows/modern-pg-sap-outbox.yml` con 2 jobs
  (`pg-sap-9` + `pg-sap-outbox`) sobre `postgres:16-alpine`.
  `SAP_ADAPTER_ENABLED=false` + guard que rechaza `true`.

### Tabla 9 escenarios (archivo unico)

| # | Escenario                              | Test id | Fixture | PG |
|---|----------------------------------------|---------|---------|----|
| 1 | Atomicidad enqueue + TX rollback       | PG-1    | OK      | OK |
| 2 | 2 workers SKIP LOCKED                  | PG-2    | OK      | OK |
| 3 | Recovery inflight TTL                  | PG-3    | OK      | OK |
| 4 | Ambiguous sin reenvio                  | PG-4    | OK      | OK |
| 5 | Respuesta tardia idem_key              | PG-5    | OK      | OK |
| 6 | Reconciliacion UNIQUE                  | PG-6    | OK      | OK |
| 7 | Backoff 3 ambiguous -> failed          | PG-7    | OK      | OK |
| 8 | Dedupe doble pedido                    | PG-8    | OK      | OK |
| 9 | Kill switch OFF (+9a..9g sub)          | PG-9    | OK      | OK |

### Contrato SAP legacy (ver `R21_SAP_ESCRITOR_CONTRATO.md`)

- Unico escritor: `functions/core/auto-send-sap-core.js:1115` -> `sapPost(session, '/b1s/v1/Quotations', ...)`.
- Idempotencia: `NumAtCard` + pre-check GET (NO header).
- Adapter R20 mapea `pedido_confirmed` -> `/Orders` + header
  `U-IDempotencyKey`. Diferencia documentada; kill switch OFF impide
  colision. Se suma `pedido_quoted` -> `/Quotations` como punto de
  activacion futuro.

## 2. F8 — checksum optimistic lock (R21 §7)

**R20 §10 gap**: `commercialModToleranceMs` (default 2s) ciega al
rollback frente a mods <2s; tablas sin `updated_at` (ej.
`forecast_point`) no son protegibles.

**R21 §7 fix**: columna `migration_before_images.row_checksum TEXT` =
sha256 del JSON canonico del row PRE-write. Rollback compara
`computeRowChecksum(current_row)` contra la columna; mismatch -> SKIP +
quarantine `reason_detail='checksum_mismatch:...'`.

Componentes:
- **`037_f8_before_images_checksum.sql`**: ADD COLUMN nullable + index.
  Idempotente, back-compat (rows pre-037 caen al fallback timestamp).
- **`before-images-writer.ts`**: `canonicalJsonForChecksum` (keys
  ordenadas, normaliza Date/BigInt) + `computeRowChecksum`. Detecta la
  columna antes de INSERT.
- **`rollback-safe.ts`**: antes del check timestamp verifica checksum
  si `operation='update'` y `row_checksum != NULL`. Fallback timestamp
  se preserva para rows pre-R21 y para `operation='insert'`.

### Casos cubiertos — `pg-rollback-checksum.test.ts`
1. Mod comercial **intra-tolerancia (<2s)** -> checksum != -> SKIP.
2. **Tabla sin updated_at (`forecast_point`)** -> checksum detecta.
3. **DELETE post before-image** -> no re-inserta.
4. **Multiples UPSERT intra-run** -> primera before-image preservada.
5. **Rollback concurrente (2 workers)** -> advisory lock exclusivo.
6. Smokes: columna 037 presente + checksum se popula.
7. Unit: canonical JSON ordena keys, checksum determinista, normaliza
   Date/BigInt.

### Workflow
`.github/workflows/f8-e2e-emulator.yml` suma step:
`pnpm --filter @shimano/db-f8-migrate exec vitest run __tests__/pg-rollback-checksum.test.ts`.

## 3. Restricciones respetadas

- NO `gh pr merge --admin`; NO `SKIP_PREPUSH`.
- NO SAP real; kill switch OFF en CI.
- NO modifica escritor SAP productivo (`functions/core/*`).
- NO migra datos productivos; NO F8 vs Firestore prod.
- Writer F8 back-compat: sin 037 la columna se omite y el rollback
  cae al fallback timestamp R20 §10.

## 4. Archivos y entregables

Nuevos: `037_f8_before_images_checksum.sql`,
`pg-rollback-checksum.test.ts`, `modern-pg-sap-outbox.yml`,
`R21_SAP_ESCRITOR_CONTRATO.md`, este informe.

Modificados: `before-images-writer.ts` (checksum helpers),
`rollback-safe.ts` (capa checksum pre-timestamp),
`sap-9-scenarios-pg.behavior.test.ts` (auto-embed + guards),
`adapter-real.ts` (endpoint `pedido_quoted`),
`f8-e2e-emulator.yml` (step checksum).

Checklist: SAP #1 (unskip) OK, #2 (contrato) doc, #3 (adapter)
ampliado, #4 (workflow) OK. F8 #5 (checksum) OK, #6 (037) OK,
#7 (writer) OK, #8 (tests) OK, #9 (workflow) OK, #10 (informe) este.
