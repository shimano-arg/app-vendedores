# R21 Frente C — CI fail-closed + setupCleanSchema + vitest + obsoletos

**Fecha:** 2026-12-02 · **Rama:** `r21/frente-c-ci-seg` · **Base:** `origin/main@9d86543e`

## Resumen

- Aggregator: grace-period 90s reemplazado por aplicabilidad explícita.
  Ausencia ya NO es "skip legítimo"; FAIL explícito.
- Pre-merge barrier nuevo workflow + detector post-merge documentado.
- `setupCleanSchema` ahora llama `assertTestDatabaseSafety()` (10 tests).
- Ruleset ID real: **17562241**. R21 agrega 2 checks (reconciliando
  R20 §F).
- Vitest 3→4 revertido: bug Node 24 + pnpm + `#module-evaluator`.
- Retiro backend-new/frontend-new: diff documentado, **no ejecutado**.

## Entregables

| File | Cambio |
|------|--------|
| `.github/workflows/modern-ci-aggregator.yml` | Reescrito R21 §8 |
| `.github/workflows/anti-admin-pre-merge-barrier.yml` | **Nuevo** |
| `.github/workflows/anti-admin-merge-detector.yml` | Doc POST-MERGE |
| `modern/packages/db/__tests__/db-setup.ts` | Guard preventivo |
| `modern/packages/db/__tests__/db-setup-safety.test.ts` | **Nuevo:** 10 tests |
| `R21_RULESET_RECONCILIACION_H1G.md` | **Nuevo** |
| `R21_VITEST_UPGRADE_ANALYSIS.md` | **Nuevo** |
| `R21_BACKEND_FRONTEND_NEW_RETIRE_DIFF.md` | **Nuevo** |

## CI fail-closed real

El aggregator antes convertía ausencia (workflow roto, YAML inválido,
trigger desactivado) en PASS silencioso pasados 90s.

R21: lista de checks aplicables se calcula en runtime desde el diff
`BASE..HEAD` contra los `paths:` declarados en cada workflow:

- 4 legacy (test, security-tests, e2e-tests, functions-with-emulator):
  siempre aplicables.
- `pg-assertions`, `pg-sap-outbox`: aplicables si tocan
  `modern/packages/db/**` o `modern/apps/api/**`.
- `Documentation safety`: aplicable si tocan `**/*.md`.

Si un check aplicable no aparece tras 30 min → FAIL. Fallback cuando
no se puede resolver BASE: todo aplicable (safer side). Logs por
check: `expected | actual | reason`.

## Pre-merge barrier

Workflow nuevo con triggers `pull_request` + `pull_request_review`.
FAIL si detecta:

- Labels: `bypass-ci`, `admin-merge`, `emergency-merge`,
  `force-merge`, `skip-checks`.
- Markers title/body/commits: `admin-merge: yes`, `bypass-ci: yes`,
  `[admin-bypass]`, `[skip-ci]`, `[skip ci]`.

Detector post-merge sigue como alerta de respaldo.

## setupCleanSchema guard

Antes de `DROP SCHEMA public CASCADE`:

1. `NODE_ENV === 'test'` o `TEST_DATABASE_URL` set.
2. Host matchea desechable (localhost/127.0.0.1/::1/embedded/`*-test`).
3. Host NO matchea cloud (`*.run.app`, `*.amazonaws.*`, `cloudsql`,
   `*.azure.*`, `*.googleapis.com`).
4. Project-id no contiene `-prod` ni `-production`.

Falla → `throw Error('setupCleanSchema refuses to run against this
database')`. 10 tests cubren happy paths + bloqueos (RDS, cloudsql,
run.app, project prod). Todos PASS.

## Ruleset reconciliación

- ID verificado vía `gh api`: **17562241** (único ruleset `target:
  branch`).
- Discrepancia R20: el payload §H1G listaba 1 check moderno; la tabla
  del informe B marcaba `pg-assertions` como "ya required" cuando no
  lo era. Error de rotulación.
- R21 propone agregar 2 (`pg-assertions` + `modern-ci-aggregator`)
  por defensa en profundidad. `pg-sap-outbox` y `Documentation
  safety` quedan fuera (path-filtered).
- Instrucciones UI + CLI + rollback documentadas.
- **No aplicado.** Requiere OK humano.

## Vitest 3→4

- Upgrade intentado con override `vitest ^4.1.12`. Install OK.
- Runtime: `ERR_PACKAGE_IMPORT_NOT_DEFINED` para `#module-evaluator`.
  Bug upstream vitest 4.x + pnpm symlinks + Node 24.
- Revertido. Suite verde con 3.2.7.
- 3 advisories moderate pendientes. Plan R22: Node 22 LTS primero.

## Retiro backend/frontend-new

- Dry-run PASS: 0 workflows, 0 imports vivos, 0 scripts root. Solo 2
  comentarios en docs/perf script (no bloquean).
- 25 alertas Dependabot (5+20). Dependabot indexa `archive/` → mover
  no cierra. Recomendación: `git mv` + `git rm` lockfiles movidos +
  entrada `dependabot.yml` ignores.
- **No ejecutado.** Requiere OK humano. App Reclamos preservado.

## Gates PASS

| Gate | Evidencia |
|------|-----------|
| Modern db tests | 48 pass / 58 skip (REQUIRE_PG unset) |
| db typecheck | clean |
| YAML syntax 3 workflows | parsea OK |
| Docs safety | 167 files PASS |
| Retire dry-run | PASS |

## Restricciones honradas

NO `gh pr merge --admin`. NO `SKIP_PREPUSH`. NO force-push. NO
desactivar required. NO allowlist vulns. NO aplicar ruleset
unilateralmente. NO retiro ejecutado. App Reclamos preservado.
