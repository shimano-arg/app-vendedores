# R19 Frente B — SAP outbox + 7 reglas IMPL real

Rama: `r19/frente-b-sap-reglas`. Base: `origin/main@3b62bb08`.

## Resumen

R18 Frente C dejó los 7 reglas marcadas IMPL pero sólo con fixtures in-memory
y un solo-worker. R19 Frente B agrega:
- Worker SAP outbox nuevo con `FOR UPDATE SKIP LOCKED` + recovery inflight.
- Adapter real-stub compat contrato legacy sin tocar SAP productivo.
- 7 reglas cada una como módulo puro + test behavior PASS.
- XLSX reparto binario con `exceljs` (reemplaza stub TSV).
- Migrations 033 (planner_positions) y 034 (pedido_lineas.fifo_index).
- Test REQUIRE_PG=1 con 2 workers concurrentes, dedupe DB, cold-restart.

## Tabla reglas

| Regla | Archivo | Tests | PASS |
|---|---|---|---|
| a) Waitlist TTL contrato legacy (7d, scope=stock-asignado-batch) | `src/rules/waitlist-ttl.ts` | `waitlist-ttl-rule.behavior.test.ts` (10 tests) | ✓ |
| b) FIFO BO→ASIG persistido + SERIALIZABLE | `src/rules/bo-asig-fifo.ts` + migr 034 `pedido_lineas.fifo_index` | `bo-asig-fifo-rule.behavior.test.ts` (10 tests) | ✓ |
| c) Ref-healing APPEND-ONLY, no destructivo | `src/rules/ref-healing-deterministic.ts` | `ref-healing-deterministic-rule.behavior.test.ts` (10 tests) | ✓ |
| d) Reparto XLSX binario (exceljs, 10 cols, fórmula F=C-E-G) | `src/exports/reparto-xlsx.ts` | `reparto-xlsx.behavior.test.ts` (10 tests) | ✓ |
| e) Auto-confirm con `pg_try_advisory_lock` | `src/workers/auto-confirm-pg-worker.ts` | `auto-confirm-pg.behavior.test.ts` (4 tests) | ✓ |
| f) Planner drag-drop persistido (overlay) | `src/repositories/planner-positions.repository.ts` + migr 033 + rutas en `src/routes/planner.ts` | `planner-positions.behavior.test.ts` (9 tests) | ✓ |
| g) Dep 11/12 breakdown (Pablo tránsito 6-7d) | `src/rules/stock-dep-breakdown.ts` | `stock-dep-breakdown-rule.behavior.test.ts` (11 tests) | ✓ |

## SAP outbox real

| Entregable | Archivo | Tests |
|---|---|---|
| Worker PG-native con SKIP LOCKED + recovery TTL + reconciliation | `src/workers/sap-outbox-worker.ts` | `sap-outbox-real.behavior.test.ts` (9 fixture + 4 PG) |
| Adapter real-stub (compat legacy, contract validation) | `src/sap/adapter-real.ts` | idem |

Transiciones (schema 032 preservado): `pending → sent (claimed) → acknowledged | failed | ambiguous`.
El naming R19 `claimed/in_progress/done` se expone en la API del worker como alias.
Backoff exponencial `baseMs * 2^(attempts-1)` cap 30 min. `maxAttempts=3` por default ⇒ 3er ambiguous promueve a `failed`.
`onSapResponse({sapDocNum, idempotencyKey})` para reconciliación tardía.

PG-mode tests (gated por REQUIRE_PG=1):
- 2 workers paralelos tomando 10 entries ⇒ claim disjunto, `claimed_A + claimed_B = 10`, 0 overlap.
- Idempotencia DB: UNIQUE(idempotency_key) + UNIQUE(aggregate_type, aggregate_id, event_type), 2do insert devuelve `created: false`.
- Cold-restart: row `sent` con `updated_at > inflightTtlMs` → segundo tick lo re-claima (`recovered >= 1`).
- CHECK constraint UNIQUE enforced a nivel PG.

## Migrations nuevas

- `035_planner_positions.sql` — tabla overlay `(user_uid, pedido_id)` UNIQUE + índice `(user_uid, column_override, position_index)`.
- `036_pedido_lineas_fifo.sql` — `ALTER TABLE pedido_lineas ADD COLUMN fifo_index BIGINT` + índice parcial `WHERE estado='backorder'` + CHECK `fifo_index > 0`.

## Verificaciones

- `pnpm test` (workspace): **1221 pass** (4 skipped PG-mode gated).
  - `apps/api`: 720 pass + 4 skipped (PG).
  - `packages/shared`: 303 pass.
  - `apps/web`: 92 pass.
  - `packages/db` (+ f8-migrate): 106 pass + 29 skipped (PG).
- `pnpm typecheck`: **0 errors** (workspace completo).
- `pnpm lint`: **0 errors** (3 warnings pre-existentes, no introducidas por R19).

## Restricciones honradas

- No Drizzle. Kysely en todos los repos nuevos.
- No deploy worker productivo. `cron-config.yaml` sin modificar.
- No HTTP contra SAP real. `adapter-real.ts` delega al mock + agrega contract-validation.
- No modificar escritor SAP productivo (`functions/sap/sync.js` sin tocar).
- Idempotencia en PG (`UNIQUE(idempotency_key)` + ON CONFLICT DO NOTHING), no en memoria.
- XLSX binario con `exceljs`; no CSV fallback.
- Ref-healing append-only; no destrucción automática. Autoflag + alias firmado requeridos para emit event.

## Cambios archivos

### Añadidos
- `modern/apps/api/src/workers/sap-outbox-worker.ts`
- `modern/apps/api/src/workers/auto-confirm-pg-worker.ts`
- `modern/apps/api/src/sap/adapter-real.ts`
- `modern/apps/api/src/rules/waitlist-ttl.ts`
- `modern/apps/api/src/rules/bo-asig-fifo.ts`
- `modern/apps/api/src/rules/ref-healing-deterministic.ts`
- `modern/apps/api/src/rules/stock-dep-breakdown.ts`
- `modern/apps/api/src/exports/reparto-xlsx.ts`
- `modern/apps/api/src/repositories/planner-positions.repository.ts`
- `modern/apps/api/__tests__/behavior/sap-outbox-real.behavior.test.ts`
- `modern/apps/api/__tests__/behavior/waitlist-ttl-rule.behavior.test.ts`
- `modern/apps/api/__tests__/behavior/bo-asig-fifo-rule.behavior.test.ts`
- `modern/apps/api/__tests__/behavior/ref-healing-deterministic-rule.behavior.test.ts`
- `modern/apps/api/__tests__/behavior/reparto-xlsx.behavior.test.ts`
- `modern/apps/api/__tests__/behavior/auto-confirm-pg.behavior.test.ts`
- `modern/apps/api/__tests__/behavior/planner-positions.behavior.test.ts`
- `modern/apps/api/__tests__/behavior/stock-dep-breakdown-rule.behavior.test.ts`
- `modern/packages/db/migrations/035_planner_positions.sql`
- `modern/packages/db/migrations/036_pedido_lineas_fifo.sql`

### Modificados
- `modern/apps/api/package.json` (+ `exceljs ^4.4.0`)
- `modern/apps/api/src/routes/planner.ts` (+ PUT/GET/DELETE `/planner/positions`)
- `modern/packages/db/src/schema.ts` (+ `PlannerPositionTable` y `Database.planner_positions`)
- `modern/packages/db/src/schema-r14.ts` (+ `fifo_index` en `PedidoLineaR14Table`)
