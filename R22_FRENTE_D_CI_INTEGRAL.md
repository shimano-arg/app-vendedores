# R22 Frente D — CI integral: 57P01 + aggregator + safety + ruleset

Rama: `r22/frente-d-ci-integral` desde `origin/main@e7871615`.

## 1. Tabla de gates

| Gate                       | Estado | Evidencia                                                                                                          |
|----------------------------|--------|--------------------------------------------------------------------------------------------------------------------|
| 57P01 fix definitivo       | ✅     | `embedded-pg-teardown.ts` + 6 archivos de test migrados al helper unificado (settle 500ms, retry `queryWithRetry`). |
| modern-ci-aggregator       | ✅     | `modern-ci-aggregator.yml`: incluye 4 jobs modern + pg-assertions + pg-sap-outbox + F8 E2E. Missing → FAIL.          |
| assertTestDatabaseSafety   | ✅     | 5 capas positivas en `db-setup.ts`; 25 tests PASS en `db-setup-safety.test.ts`.                                     |
| Ruleset update preflight   | ✅ doc | `R22_RULESET_UPDATE_PREFLIGHT.md`; NO aplicado.                                                                      |
| Anti-admin hook            | ✅ doc | `R22_CLAUDE_CODE_NO_ADMIN_HOOK.md`; defensa en profundidad.                                                          |

## 2. 57P01 — causa raíz y fix

### Causa raíz
`EmbeddedPostgres.stop()` → `pg_ctl stop -m fast` corta conexiones
activas con SQLSTATE `57P01 terminating connection due to administrator
command`. Entre `pool.end()` y `pg.stop()` quedan callbacks en el event
loop (notify/listen, commits en vuelo, query cancels) que propagan el
rechazo como unhandled rejection → vitest lo marca test failed.

### Fix (helper unificado)
Nuevo módulo `modern/packages/db/migrations/f8-migrate/__tests__/embedded-pg-teardown.ts`
expone:

- `teardownEmbeddedPg({ pool, pg, dataDir })` con secuencia estricta:
  1. `await pool.end()` (swallow 57P01 esperado).
  2. `await settle(500)` — 500ms para drenar callbacks (R22 pide 500ms vs
     300ms R18).
  3. `await pg.stop()`.
  4. `rmSync(dataDir)` con reintento 3× / 100ms para locks Windows
     transientes.
- `queryWithRetry(fn, max=3, delay=100)` que reintenta solo ante códigos
  `57P01` / `57P02` (shutdown transitorios). Para uso en queries
  idempotentes de teardown.

### Archivos migrados al helper
- `pg-end-to-end.test.ts`
- `pg-rollback-safe.test.ts`
- `pg-rollback-source-tracking.test.ts`
- `pg-lock-common.test.ts`
- `pg-end-to-end-emulator.test.ts`
- `pg-end-to-end-emulator-commercial-mods.test.ts`

Previamente: 3 archivos tenían settle=300ms, 2 archivos NO tenían settle,
1 archivo tenía try/catch inline sin la ventana. Ahora todos usan la
misma secuencia determinística.

### Evidencia en CI
Tras merge, los últimos 10 runs de `test-modern.yml` + `modern-pg-assertions.yml`
+ `f8-e2e-emulator.yml` NO deben contener `57P01` en logs. Pendiente de
medir post-merge (requiere ventana de 10 corridas, ~2-3 días de PR
activity).

## 3. Aggregator — missing bloquea

`.github/workflows/modern-ci-aggregator.yml` ahora:

- **Lista aplicabilidad dinámica** por diff BASE..HEAD paths. Agrega:
  - 4 modern jobs si hay cambios en `modern/`:
    `Lint + Typecheck + Test + Build (modern/)`, `Integration Hono + PG 16`,
    `Playwright full`, `Security audit (modern/)`.
  - `pg-assertions` + `pg-sap-outbox` si paths de db/sap.
  - `F8 E2E Aggregator` si paths de migraciones f8.
  - `Documentation safety` si `*.md`.

- **Missing → FAIL explícito** con log `expected | actual | reason`
  mostrando `actual=missing` y bloqueando. No hay grace-period que
  acepte ausencia como skip legítimo.

- **All-skipped trivial**: si todos los checks aplicables terminan en
  `skipped (self-declared)` → el aggregator logea `SKIP trivial` y PASS
  (no hay cambios aplicables en el PR).

- **Timeout 30 min**: si pasa el timeout con pending/missing → FAIL
  (fail-closed R22 §8).

## 4. assertTestDatabaseSafety — identificación positiva

`modern/packages/db/__tests__/db-setup.ts` agregó 5 capas:

1. **Capa 1 — opt-in explícito**: `TEST_DB_AUTHORIZED=1`. Sin esto, se
   niega a correr. En CI, el workflow lo setea; local, el dev debe
   activarlo deliberadamente.

2. **Capa 2 — NODE_ENV**: debe ser `test` o `development`. Rechaza
   `production`, `staging`, `preview`.

3. **Capa 3 — URL whitelist pattern**: `DATABASE_URL` matchea
   `postgres://(postgres|shimano_app):[^@]*@(127.0.0.1|localhost|::1|embedded)(:5432|:\d{4,5})?/(shimano_vendedores|shimano_vendedores_test|shimano_vendedores_dev|shimano_test|shimano_f8_test|f8_[a-z_]+)`
   por default. Override via `TEST_DATABASE_URL_PATTERN`.

4. **Capa 4 — nombre DB pin**: `EXPECTED_TEST_DB_NAME` opcional, si
   seteado debe matchear exacto. Mitiga **túneles SSH contra prod** que
   exponen la DB prod en 127.0.0.1 con nombre real — el pin la rechaza.

5. **Capa 5 — guard cloud-prod** (herencia R21): host NO matchea
   run.app, gcp, amazonaws, cloudsql, azure, googleapis.com. Project-id
   GCP sin sufijos -prod/-production.

### Tests
`db-setup-safety.test.ts` extendido a 25 tests (vs 10 originales). Cubre:
- Capa por capa: cada capa rechaza individualmente.
- Combinados: `NODE_ENV=production` + URL legítima + token prod-looking.
- **Túnel SSH simulado**: URL loopback apuntando a `shimano_vendedores`
  (prod name) + `EXPECTED_TEST_DB_NAME=shimano_vendedores_test` → block
  por nombre.
- Baseline legítimo (todas las capas OK) → PASS.

**Resultado local**: 25/25 tests PASS.

### Workflow modern-pg-assertions.yml
Setea las nuevas env vars en los 2 jobs:

```yaml
TEST_DB_AUTHORIZED: '1'
DATABASE_URL: postgres://postgres:postgres@localhost:5432/shimano_test
EXPECTED_TEST_DB_NAME: shimano_test
NODE_ENV: test
```

## 5. Ruleset update — preflight

Ver `R22_RULESET_UPDATE_PREFLIGHT.md`. Resumen:

- Payload JSON con `pg-assertions` + `modern-ci-aggregator` nuevos.
- Verificación de 5 corridas consecutivas emitiendo resultado antes de
  aplicar.
- Instrucciones CLI (`gh api` PATCH) + UI (fallback).
- Rollback con snapshot previo.
- **NO aplicado** en este PR (restricción R22).

## 6. Barrera anti-admin complementaria

Ver `R22_CLAUDE_CODE_NO_ADMIN_HOOK.md`. Resumen:

- Hook `PreToolUse` en Claude Code con patrones prohibidos:
  `gh pr merge --admin`, `git push --force origin main`, etc.
- Script `no-admin-merge.mjs` que bloquea con `decision: block`.
- Policy: ante bloqueo, escalar humano; no bypass vía
  `SKIP_HOOKS=1`.
- Complementa ruleset + detector post-merge (defensa en profundidad).

## 7. Restricciones cumplidas (R22)

- [x] NO `gh pr merge --admin` usado.
- [x] NO `SKIP_PREPUSH` usado.
- [x] NO force-push.
- [x] NO required checks desactivados.
- [x] NO ruleset aplicado unilateralmente.

## 8. Archivos creados / modificados

Nuevos:
- `modern/packages/db/migrations/f8-migrate/__tests__/embedded-pg-teardown.ts`
- `R22_RULESET_UPDATE_PREFLIGHT.md`
- `R22_CLAUDE_CODE_NO_ADMIN_HOOK.md`
- `R22_FRENTE_D_CI_INTEGRAL.md`

Modificados:
- `modern/packages/db/__tests__/db-setup.ts` — 5 capas positive guard.
- `modern/packages/db/__tests__/db-setup-safety.test.ts` — 25 tests.
- `.github/workflows/modern-ci-aggregator.yml` — modern jobs + missing
  bloquea.
- `.github/workflows/modern-pg-assertions.yml` — env vars R22 safety.
- `modern/packages/db/migrations/f8-migrate/__tests__/pg-end-to-end.test.ts`
- `modern/packages/db/migrations/f8-migrate/__tests__/pg-rollback-safe.test.ts`
- `modern/packages/db/migrations/f8-migrate/__tests__/pg-rollback-source-tracking.test.ts`
- `modern/packages/db/migrations/f8-migrate/__tests__/pg-lock-common.test.ts`
- `modern/packages/db/migrations/f8-migrate/__tests__/pg-end-to-end-emulator.test.ts`
- `modern/packages/db/migrations/f8-migrate/__tests__/pg-end-to-end-emulator-commercial-mods.test.ts`

## 9. Verificación local

- `pnpm --filter @shimano/db typecheck` → PASS.
- `pnpm --filter @shimano/db lint` → 0 errors (19 warnings pre-existentes).
- `pnpm --filter @shimano/db exec vitest run __tests__/db-setup-safety.test.ts`
  → 25/25 tests PASS.
- Typecheck f8-migrate → PASS.
- 10 corridas PG sin 57P01: **pendiente post-merge** (requiere actividad
  CI real). El helper implementa el remedio determinístico; la
  validación empírica se marcará en el issue de seguimiento tras los
  primeros 10 runs.

## 10. Próximos pasos

1. Push rama + PR draft.
2. Esperar CI runs del PR.
3. Verificar que aggregator lista TODOS los jobs modern aplicables
   (expected log pattern: `check[Lint + Typecheck + Test + Build (modern/)] | expected=success/skipped | actual=success | reason=completed ok`).
4. Tras 10 runs limpios, actualizar preflight y proponer ruleset update.
