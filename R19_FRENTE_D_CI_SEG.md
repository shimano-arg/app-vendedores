# R19 Frente D — CI integral + 29 assertions + 40 vulns + Doc safety

**Rama**: `r19/frente-d-ci-integral` (PR draft).
**Base**: `origin/main@3b62bb08`.
**Fecha**: 2026-12-01.

## Resumen ejecutivo

Se consolidan 9 entregables del plan R19 §5 en un solo PR sobre los 4
problemas detectados post R18:

1. Conflicto `beforeAll` migrate vs tabla `migrations` -> resuelto con
   helper `db-setup.ts` que hace `DROP SCHEMA public CASCADE` +
   recreate antes de aplicar las 32 migraciones.
2. 29 assertions no eran required en CI -> nuevo workflow dedicado
   `modern-pg-assertions.yml` con `REQUIRE_PG=1` enforce (helper tira si
   falta la env).
3. Aggregator no required a nivel repo -> nuevo workflow
   `modern-ci-aggregator.yml` que agrega 5 checks cross-workflow.
4. 40 Dependabot alerts investigadas una por una -> overrides aplicables
   en commits del PR, resto documentado como deuda.
5. Tolerancia 404 en targets quitada -> implementado `POST /targets`
   real.
6. Docs Safety FAIL (pre-existente) -> root cause (literal project-id en
   3 .md); reemplazado por placeholder `<PROJECT_ID>`.
7. Branch protection `R19/*` -> documentada peticion de ruleset; NO
   aplicada unilateralmente.

## Tabla de gates

| Gate | Estado | Required (hoy) | Required (propuesto) | Workflow/Archivo |
|------|--------|:--:|:--:|------|
| `test` | OK | ✓ | ✓ | `.github/workflows/test-and-lint.yml` |
| `security-tests` | OK | ✓ | ✓ | `.github/workflows/test-and-lint.yml` |
| `functions-with-emulator` | OK | ✓ | ✓ | `.github/workflows/test-and-lint.yml` |
| `e2e-tests` | OK | ✓ | ✓ | `.github/workflows/test-and-lint.yml` |
| `pg-assertions` | NUEVO | ✗ | ✓ | `.github/workflows/modern-pg-assertions.yml` |
| `modern-ci-aggregator` | NUEVO | ✗ | ✓ | `.github/workflows/modern-ci-aggregator.yml` |
| `test-modern-aggregator` | OK | ✗ | ✗ | `.github/workflows/test-modern.yml` (interno) |
| `Documentation safety` | **FIX** | ✗ | ✗ | `.github/workflows/docs-safety.yml` + `scripts/verify-docs-safety.mjs` |

Nota: los 2 nuevos checks (`pg-assertions`, `modern-ci-aggregator`) NO se
agregaron unilateralmente al ruleset `Protect main` (id 17562241). Ver
`R19_RULESET_CHANGES_REQUEST.md` con el payload JSON y los `gh api PUT/POST`
exactos. El PR describe el delta esperado; la aplicacion requiere el visto
bueno de Mariano.

## Entregables (map a plan R19 §5)

1. `modern/packages/db/__tests__/db-setup.ts` — helper unificado con:
   - `requirePgEnv()`: tira si `REQUIRE_PG != 1` (fail-fast CI).
   - `pgPoolFromEnv()`: factory Pool basada en envs estandar.
   - `setupCleanSchema(pool)`: DROP SCHEMA public CASCADE + CREATE +
     aplicar 32 migraciones en orden. Resuelve el problema de triggers
     duplicados (PG 16 no soporta `IF NOT EXISTS` en `CREATE TRIGGER`).

2. `modern/packages/db/__tests__/pg-assertions/pg-assertions-29.test.ts`
   — 29 assertions (17 originales R18 Frente E migrados + 12 nuevos
   R19): triggers geo, catalogo, prevent_stale, f8_reject (12 tablas),
   set_updated_at, target_altas_no_dup, notifications UNIQUE,
   source_updated_at shape, backorder_items FIFO index, v_planner
   columnas estado, sap_outbox idempotency.

3. `.github/workflows/modern-pg-assertions.yml` — PG 16 service +
   `REQUIRE_PG=1` + `pnpm exec vitest run __tests__/pg-assertions/`.

4. `.github/workflows/modern-ci-aggregator.yml` — espera y evalua los 5
   check runs (`test`, `security-tests`, `functions-with-emulator`,
   `e2e-tests`, `pg-assertions`) via `gh api`. Short-circuit en failure,
   polling con backoff hasta 25 min.

5. `R19_RULESET_CHANGES_REQUEST.md` — delta JSON para ruleset 17562241
   + ruleset nuevo "Protect R19 branches" + instrucciones `gh api
   PUT/POST` + rollback.

6. `modern/apps/api/src/routes/targets.ts` — `POST /targets` real que
   acepta `{ vendedorId, periodo: 'YYYY-MM', montoMeta }` y mapea al
   `upsertTarget` existente con las reglas vendor-scope. E2E
   `modern/apps/web/e2e/targets.spec.ts` queda sin tolerancia 404
   (`expect([201, 400, 409])`).

7. `docs-safety` root cause: el script `scripts/verify-docs-safety.mjs`
   detectaba el literal del project id de produccion en 3 archivos:
   `R17_F4_RUNBOOK_EJECUTABLE.md`, `R18_FRENTE_F_G9_STATUS.md`,
   `docs/runbooks/R10_F4_CORTE_PRODUCTIVO.md`. Reemplazado por
   `<PROJECT_ID>` placeholder (preserva intencion runbook sin exponer
   identidad del entorno, per `CLAUDE.md` §Seguridad y privacidad).
   Verificacion: `node scripts/verify-docs-safety.mjs` -> passed
   (142 Markdown files).

8. `R19_DEPENDABOT_40_ANALYSIS.md` — tabla de las 40 alertas abiertas:
   5 CRIT + 6 HIGH + 28 MED + 1 LOW. Patches aplicados en el PR:
   - `apps/app-reclamos/package.json` overrides para `cross-spawn`
     (CRIT CVE-2026-137199), `minimatch`, `uuid`, `@vitest/mocker`
     (cierra 5 alertas).
   - `functions/package.json` override `qs^6.16.1` (cierra 2 alertas
     MED runtime).
   - Deuda documentada: `backend-new/` y `frontend-new/` (sin CI
     activo, 20 alertas) requieren decision retiro vs major upgrade;
     `modern/` vitest 3 -> 4/5 (11 MED dev) en PR dedicado.

9. Branch protection `R19/*` — payload ruleset secundario (ver §2 de
   `R19_RULESET_CHANGES_REQUEST.md`) con los mismos 6 checks required.

## Verificaciones realizadas

- `pnpm --filter @shimano/api typecheck` — PASS.
- `pnpm --filter @shimano/db typecheck` — PASS.
- `pnpm --filter "./packages/*" build` — PASS.
- `pnpm exec vitest run __tests__/pg-assertions/` sin REQUIRE_PG -> 29
  tests collected / 29 skipped (comportamiento esperado local).
- `node scripts/verify-docs-safety.mjs` -> passed.

## Restricciones respetadas

- NO se aplico el ruleset unilateralmente.
- NO se acepto el 404 en Targets (POST implementado).
- NO se agrego allowlist para HIGH/CRIT en security-audit gate.
- El merge del PR NO exige aggregator required (todavia); eso pide la
  autorizacion segun §R19_RULESET_CHANGES_REQUEST.md.

## Siguiente iteracion

1. Correr el PR hasta `pg-assertions` verde en CI (requiere que el runner
   levante PG 16 service con los envs del workflow).
2. Correr `modern-ci-aggregator` verde en main una vez para que GitHub
   registre el context y permita agregarlo al ruleset.
3. Aplicar las 2 modificaciones de ruleset (ver instrucciones §Autorizacion).
4. PR dedicado R19/vitest-4-bump para cerrar las 11 MED dev-only de
   modern/.
5. Decision sobre `backend-new/` / `frontend-new/`: retiro o upgrade.

## Archivos modificados / creados en este PR

Creados:
- `modern/packages/db/__tests__/db-setup.ts`
- `modern/packages/db/__tests__/pg-assertions/pg-assertions-29.test.ts`
- `.github/workflows/modern-pg-assertions.yml`
- `.github/workflows/modern-ci-aggregator.yml`
- `R19_RULESET_CHANGES_REQUEST.md`
- `R19_DEPENDABOT_40_ANALYSIS.md`
- `R19_FRENTE_D_CI_SEG.md` (este archivo)

Modificados:
- `.github/workflows/test-modern.yml` (renombrado aggregator interno a
  `test-modern-aggregator` para evitar colision con el workflow repo-wide).
- `modern/apps/api/src/routes/targets.ts` (+ `POST /targets`).
- `modern/apps/web/e2e/targets.spec.ts` (sin tolerancia 404).
- `apps/app-reclamos/package.json` (overrides vuln).
- `functions/package.json` (override qs).
- `R17_F4_RUNBOOK_EJECUTABLE.md` (placeholder <PROJECT_ID>).
- `R18_FRENTE_F_G9_STATUS.md` (idem).
- `docs/runbooks/R10_F4_CORTE_PRODUCTIVO.md` (idem).
