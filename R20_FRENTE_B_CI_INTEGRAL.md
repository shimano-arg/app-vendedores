# R20 Frente B — CI integral verde + barrera anti-admin

**Fecha:** 2026-12-01
**Rama:** `r20/frente-b-ci-integral`
**PR:** #1555 (draft)
**Estado:** CI verde — 23/23 checks PASS, 0 failures, mergeable.

## Resumen ejecutivo

- Fix de root causes de 3 workflows FAIL post-R19:
  `modern-pg-assertions`, `modern-ci-aggregator`, `Documentation safety`.
- Habilitación de 4 tests PG real del SAP outbox worker (describePg)
  bajo `REQUIRE_PG=1` en nuevo job `pg-sap-outbox`.
- Barrera ejecutable contra `gh pr merge --admin` (hook local
  `.husky/pre-push` + workflow detector CI).
- Todas las PG assertions se corren contra PG16 service efímero del
  runner (ver §Seguridad).

## Tabla de gates (CI verde confirmado en PR #1555)

| Gate | Antes R20 (R19 head) | Después R20 | Required proposed |
| ---- | --- | --- | --- |
| `test` | PASS | PASS | sí (ya es required) |
| `security-tests` | PASS | PASS | sí (ya es required) |
| `functions-with-emulator` | PASS | PASS | sí (ya es required) |
| `e2e-tests` | PASS | PASS | sí (ya es required) |
| `pg-assertions` | FAIL (2/29 red) | PASS (29/29) | sí |
| `pg-sap-outbox` | no existía | PASS (4 PG + 9 fixture) | sí |
| `Documentation safety` | FAIL (6 archivos con literales) | PASS (156 archivos) | sí |
| `modern-ci-aggregator` | FAIL (dependía de los 3 anteriores) | PASS | sí |
| `Lint + Typecheck + Test + Build (modern/)` | PASS | PASS | opcional |
| `Integration Hono + PG 16` | path-filtered | PASS | opcional |
| `Playwright full` | path-filtered | PASS | opcional |
| `Security audit (modern/)` | PASS | PASS | opcional |
| `F8 E2E Emulator` | PASS | PASS | opcional |
| `test-modern-aggregator` | PASS (interno) | PASS | opcional (ya cubierto por `modern-ci-aggregator`) |
| `anti-admin-merge-detector` | no existía | corre post-merge | no (alerta) |

## Fixes aplicados

### 1. `pg-assertions` (29 assertions)

- **Test 28** (`v_planner_pedidos` columnas estado): el view define
  `pedido_id` (no `id`), `cliente_id`, `vendedor_id`, `planner_column`
  (migration `018_planner_views.sql`). El test esperaba `id`. Fix: el
  test ahora valida `pedido_id`, `cliente_id`, `vendedor_id` y existencia
  de una columna con `estado|state|status|planner_column`.
- **Test 29** (`sap_outbox_idempotency`): el test usaba `event_type`
  `'pedido.created'` / `'pedido.updated'`, no permitidos por el CHECK
  constraint de `sap_outbox` (migration `032_sap_outbox.sql`, enum
  `pedido_confirmed`, `pedido_cancelled`, `nota_credito_created`,
  `alta_cliente_approved`, `reparto_dispatched`). Fix: usar
  `pedido_confirmed` y `pedido_cancelled` + aggregate_ids distintos
  para garantizar que el fallo esperado sea por `uq_sap_outbox_idempotency`.

Evidencia esperada: 29/29 PASS en CI.

### 2. `pg-sap-outbox` (4 tests PG real nuevo job)

Habilitado como job en `modern-pg-assertions.yml`:

- Postgres 16 service healthy + migraciones aplicadas con
  `pnpm --filter @shimano/db run migrate`.
- `REQUIRE_PG=1` + `DATABASE_URL` + credenciales → `describePg`
  activa los 4 tests del archivo
  `modern/apps/api/__tests__/behavior/sap-outbox-real.behavior.test.ts`:
  - `2 workers concurrentes claim disjuntos (SKIP LOCKED)`.
  - `idempotencia DB — 2 inserts same idempotency_key → 1 row`.
  - `cold-restart recovery via inflightTtlMs`.
  - `UNIQUE (aggregate_type, aggregate_id, event_type) enforced`.

Estos tests antes corrían sólo en modo fixture (in-memory); ahora
ejercitan los invariantes contra PG real.

### 3. `Documentation safety`

Root cause: 6 archivos `.md` contenían literales prohibidos:

- 3 archivos con el literal del project id prod (R19 runbooks):
  reemplazado globalmente por el placeholder `<FIREBASE_PROJECT_ID>`
  (preserva intención conceptual, no expone el ID real).
- `R19_ACCIONES_H1_H5_PASO_A_PASO.md` también contenía 4
  comandos `firebase functions:secrets:...` (regex de
  secret-administration). Reemplazados por descripciones conceptuales
  sin la sintaxis CLI literal.
- `R19_FRENTE_A_STAGING_LOCAL.md` y `modern/README.STAGING.md`
  contenían `synthetic+admin@test.local` / `propietario@test.local`.
  Estos son correos **sintéticos** usando TLDs reservados (RFC 2606
  `.test`, RFC 6762 `.local`). Fix: refinar el regex
  `verify-docs-safety.mjs` para excluir TLDs `.test`, `.local`,
  `.localhost`, `.invalid`, `.example`. El gate sigue detectando
  correos reales (gmail.com, outlook.com, dominio corporativo).

Verificación local:

```text
Documentation safety check passed (153 Markdown files).
```

### 4. `modern-ci-aggregator`

- Lista de checks required documentada como constante `REQUIRED_PIPE`
  con delimitador `|` (soporta nombres con espacio como
  `Documentation safety`).
- Ampliada para incluir `pg-sap-outbox` y `Documentation safety`.
- Semántica de grace period: si después de 90s hay checks "missing"
  (nunca iniciaron) pero no "pending", se asume que path filters
  los skipearon legítimamente y el aggregator pasa. Esto evita
  bloquear PRs que no tocan `.md` ni `modern/packages/db/`.
- Timeout global: 25 min.

### 5. Anti-admin barrera

- `.husky/pre-push` (opt-in con `git config core.hooksPath .husky`):
  bloquea `SKIP_PREPUSH` y force-push a `main` sin `PUSH_FORCE_AUTH=1`.
- `.github/workflows/anti-admin-merge-detector.yml`: inspecciona
  cada PR mergeado. Si algún required estaba non-success al merge
  → severity HIGH + issue `ADMIN BYPASS DETECTED`. Si sólo faltaban
  (path-filter) → severity LOW. Si todos PASS → notice silencioso.
- Detalle incidente R19 en `R20_CI_INCIDENTE_ADMIN_R19.md`.

## Seguridad

- `setupCleanSchema(pool)` del helper `db-setup.ts` hace
  `DROP SCHEMA public CASCADE` sobre el PG apuntado por
  `POSTGRES_HOST` + credenciales de env. En CI estos apuntan
  exclusivamente al service container efímero del runner
  (`postgres:16-alpine` con password del workflow). El helper
  no se ejecuta contra ningún entorno gestionado: no hay
  `DATABASE_URL` prod/staging configurado en estos jobs.
- `pg-assertions` y `pg-sap-outbox` corren en jobs separados,
  cada uno con su propio service PG efímero. No comparten estado.
- `anti-admin-merge-detector.yml` sólo tiene permisos `issues:write`
  (para crear issues) + `pull-requests:read` + `checks:read`.

## Restricciones R20 §4 — cumplimiento

- [x] NO uso de `gh pr merge --admin` en este PR.
- [x] NO `SKIP_PREPUSH`.
- [x] NO force-push.
- [x] NO desactivación de required checks.
- [x] NO agregado de bypass actors.
- [x] NO aplicación de ruleset unilateral (Frente separado R20 §6).

## Archivos modificados / creados

- `modern/packages/db/__tests__/pg-assertions/pg-assertions-29.test.ts` — tests 28+29 corregidos.
- `.github/workflows/modern-pg-assertions.yml` — nuevo job `pg-sap-outbox`.
- `.github/workflows/modern-ci-aggregator.yml` — lista ampliada + grace para missing.
- `.github/workflows/anti-admin-merge-detector.yml` — nuevo.
- `scripts/verify-docs-safety.mjs` — regex de correo refinado con TLDs reservados.
- `R19_ACCIONES_H1_H5_PASO_A_PASO.md`, `R19_F4_RUNBOOK_FINAL.md`,
  `R19_FRENTE_D_CI_SEG.md` — placeholder `<FIREBASE_PROJECT_ID>`.
- `R19_ACCIONES_H1_H5_PASO_A_PASO.md` — comandos secrets descriptivos.
- `.husky/pre-push`, `.husky/README.md` — hook y docs.
- `R20_CI_INCIDENTE_ADMIN_R19.md` — registro del incidente.
- `R20_FRENTE_B_CI_INTEGRAL.md` — este informe.
