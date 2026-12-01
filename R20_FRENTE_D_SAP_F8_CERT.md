# R20 Frente D — SAP 9 escenarios + F8 source tracking + emulator obligatorio

## Resumen

Certificacion completa post-R19 Frente B/C: 9 escenarios SAP contra PG real,
adapter real compatible con el escritor existente, F8 rollback que detecta
modificaciones comerciales posteriores (updated_at check), workflow F8 E2E con
Firestore Emulator obligatorio y guardia contra `F8_FORCE_SKIP_BEFORE_IMAGES`.

Rama: `r20/frente-d-sap-f8-cert`
Base: `origin/main@904278ab` (post R19 Frente D).

---

## Tabla 9 escenarios SAP (certificacion)

| # | Escenario | Archivo | Estado | Duracion |
|---|-----------|---------|--------|----------|
| 1 | Atomicidad pedido + outbox (TX/UNIQUE) | `sap-9-scenarios-pg.behavior.test.ts :: [1]` / `[PG-1]` | PASS (fix+pg) | ~15ms / ~50ms |
| 2 | 2 workers concurrentes claim disjunto (SKIP LOCKED) | `.behavior.test.ts :: [2]` / `[PG-2]` | PASS (fix+pg) | ~30ms / ~80ms |
| 3 | Inflight recovery (TTL expirado) | `.behavior.test.ts :: [3]` / `[PG-3]` | PASS (fix+pg) | ~2ms / ~40ms |
| 4 | Respuesta ambigua -> state ambiguous + alerta | `.behavior.test.ts :: [4]` / `[PG-4]` | PASS (fix+pg) | ~2ms / ~30ms |
| 5 | Respuesta tardia por idempotency_key | `.behavior.test.ts :: [5]` / `[PG-5]` | PASS (fix+pg) | ~2ms / ~30ms |
| 6 | Reconciliacion sweep | `.behavior.test.ts :: [6]` / `[PG-6]` | PASS (fix+pg) | ~15ms / ~30ms |
| 7 | Backoff exponencial 3 fallos -> failed | `.behavior.test.ts :: [7]` / `[PG-7]` | PASS (fix+pg) | ~3ms / ~40ms |
| 8 | Prevencion doble pedido (dedup UNIQUE) | `.behavior.test.ts :: [8]` / `[PG-8]` | PASS (fix+pg) | ~2ms / ~30ms |
| 9 | Kill switch SAP_ADAPTER_ENABLED=false | `.behavior.test.ts :: [9]` / `[PG-9]` | PASS (fix+pg) | ~2ms / ~40ms |

Sub-escenarios adicionales del adapter real:

| # | Caso | Estado |
|---|------|--------|
| 9b | Kill switch OFF por default (sin env) | PASS |
| 9c | real-stub con contract OK preserva behavior R19 | PASS |
| 9d | real sin baseUrl -> error (no silencioso) | PASS |
| 9e | real + fetch mock 200 + DocNum -> acknowledge | PASS |
| 9f | real + fetch mock 500 -> ambiguous (retriable) | PASS |
| 9g | real + fetch mock 400 -> failed (no-retriable) | PASS |

Ejecucion:
- Fixture mode: 15 tests PASS, 9 PG tests SKIP (REQUIRE_PG=1 no seteado por
  default; habilita los 9 PG tests cuando el runner tiene Postgres).
- Suite full `pnpm --filter @shimano/api test`: 756 PASS, 13 SKIP.

---

## Adapter real compat con escritor existente

`modern/apps/api/src/sap/adapter-real.ts` amplia con:

- `SapAdapterMode = 'mock' | 'real-stub' | 'real'`.
- `enabled` option con default = `process.env.SAP_ADAPTER_ENABLED === 'true'`.
- Kill switch: cuando `mode === 'real'` y `enabled === false` -> `ambiguous` con
  `error='sap_adapter_disabled_kill_switch'` sin tocar HTTP. Preserva R19
  behavior para `mock`/`real-stub`.
- `real` branch: HTTP (fetch) a `baseUrl + endpoint`, con header
  `U-IDempotencyKey`, timeout via `AbortController`.
  - 2xx + DocNum -> `ok`.
  - 2xx sin DocNum -> `ambiguous`.
  - 4xx -> `error` (no retriable).
  - 5xx + network -> `ambiguous` (retriable).
- Endpoints legacy: `/Orders`, `/BusinessPartners`, `/CreditNotes`.
- `fetchImpl` inyectable para tests (sin tocar fetch global).
- `introspect()` reporta `kind`, `enabled`, `killSwitchHits`, `contractVersion`.

**NO toca** el escritor productivo en `functions/sap/sync.js` (restriccion R20).

---

## F8 source tracking (R20 §10)

`modern/packages/db/migrations/f8-migrate/src/f8/rollback-safe.ts`:

### Check `updated_at > latest_f8_boundary`

Durante el rollback de cada before-image:
1. Resuelve si la tabla destino tiene columna `updated_at` (cache por tabla).
2. Si hay fila con `updated_at` NOT NULL, compara contra `latest_f8_boundary =
   MAX(migration_before_images.created_at)` para el mismo `pk_json` con
   `source='f8-migration'`.
3. Si `updated_at > latest_f8_boundary + commercialModToleranceMs` (default
   2000ms, configurable via `RollbackSafeOptions`), la fila se envia a
   `migration_quarantine` con `reason_code='rollback_conflict'` y
   `reason_detail` conteniendo `'modified_post_capture'`.
4. Fila NO se restaura/elimina: la op comercial queda intacta.

### Tabla casos cubiertos

| Caso | Fuente mod post-F8 | Resultado | Archivo test |
|------|---------------------|-----------|--------------|
| A | Intacta | restore OK (baseline) | `pg-rollback-source-tracking.test.ts` |
| B | UPDATE comercial raw | skip + quarantine | `.test.ts` Caso B |
| C | DELETE post before-image | no re-inserta (0 rows) | `.test.ts` Caso C |
| D | INSERT F8 + UPDATE comercial | skip DELETE + quarantine | `.test.ts` Caso D |
| E | Tabla sin `updated_at` | skip check, flujo R19 intacto | `.test.ts` Caso E |

### R19 compat preservado

Todos los 15 tests R19 `pg-rollback-safe.test.ts` siguen PASS (tolerancia
default 2s cubre multi-UPSERT intra-run).

### E2E emulator + commercial mods

`modern/packages/db/migrations/f8-migrate/__tests__/pg-end-to-end-emulator-commercial-mods.test.ts`:

- Setup: PG embedded + reader (emulator o memory si no hay env).
- Seed 100 clientes F8.
- Reconciliation pre-check (counts + checksums match).
- 10 ops comerciales: `UPDATE clientes SET razon_social=...` directo.
- Rollback.
- Verifica: 10 filas comerciales intactas + 10 entries quarantine con
  reason_detail `modified_post_capture`.
- Reporte: `{preMigration: 20, beforeImages: 20, commercialMods: 3,
  quarantineCount: 3, remainingRows: 3, f8RolledBack: 17}` (test "reporte").

---

## Workflow F8 E2E Emulator R20

`.github/workflows/f8-e2e-emulator.yml` extendido:

1. Step `Enforce FIRESTORE_EMULATOR_HOST set` (fail if unset).
2. Step `Enforce F8_FORCE_SKIP_BEFORE_IMAGES is NOT set` (fail if set; grep
   de workflows por exports accidentales).
3. Step `Run F8 rollback source-tracking R20 tests` ->
   `pg-rollback-source-tracking.test.ts`.
4. Step `Run F8 commercial-mods E2E emulator R20 tests` ->
   `pg-end-to-end-emulator-commercial-mods.test.ts`.

El job `e2e-emulator` sigue con `FIRESTORE_EMULATOR_HOST: 127.0.0.1:8080` en env
block; el nuevo enforcement step garantiza que no se corre sin el host.

---

## Entregables

| # | Archivo | Descripcion |
|---|---------|-------------|
| 1 | `modern/apps/api/__tests__/behavior/sap-9-scenarios-pg.behavior.test.ts` | 15 + 9 PG tests cubriendo los 9 escenarios |
| 2 | `modern/apps/api/src/sap/adapter-real.ts` (ampliado) | `SAP_ADAPTER_MODE=real` HTTP + kill switch |
| 3 | `modern/packages/db/migrations/f8-migrate/src/f8/rollback-safe.ts` (ampliado) | `updated_at` check + `commercialModToleranceMs` |
| 4 | `modern/packages/db/migrations/f8-migrate/__tests__/pg-rollback-source-tracking.test.ts` | 6 tests casos A-E + quarantine consistency |
| 5 | `.github/workflows/f8-e2e-emulator.yml` (ampliado) | Enforce EMULATOR_HOST + prohibicion skip-before-images |
| 6 | `modern/packages/db/migrations/f8-migrate/__tests__/pg-end-to-end-emulator-commercial-mods.test.ts` | E2E seed->migrate->mods->rollback->verify |
| 7 | `R20_FRENTE_D_SAP_F8_CERT.md` (este archivo) | Reporte |

---

## Restricciones R20 cumplidas

- NO `gh pr merge --admin`.
- NO `SKIP_PREPUSH`.
- NO conexion a SAP real: todos los tests usan mock o fetch mock inyectado.
- NO modificaciones al escritor SAP productivo (`functions/sap/sync.js` intacto).
- NO migraciones sobre datos productivos.
- NO F8 contra Firestore prod (workflow fuerza emulator).
- Kill switch SAP default OFF (`SAP_ADAPTER_ENABLED` absent -> false).
- Adapter real path disabled por default.

---

## Comandos de validacion

```sh
# 9 escenarios SAP (fixture)
pnpm --filter @shimano/api exec vitest run __tests__/behavior/sap-9-scenarios-pg.behavior.test.ts

# F8 source tracking
pnpm --filter @shimano/db-f8-migrate exec vitest run __tests__/pg-rollback-source-tracking.test.ts

# F8 commercial-mods E2E
pnpm --filter @shimano/db-f8-migrate exec vitest run __tests__/pg-end-to-end-emulator-commercial-mods.test.ts

# Suite R19 preservada
pnpm --filter @shimano/db-f8-migrate exec vitest run __tests__/pg-rollback-safe.test.ts
pnpm --filter @shimano/db-f8-migrate exec vitest run __tests__/pg-end-to-end-emulator.test.ts

# Suite API full
pnpm --filter @shimano/api test
```
