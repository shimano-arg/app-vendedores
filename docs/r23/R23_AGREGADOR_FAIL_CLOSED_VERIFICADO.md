# R23 Frente D §9.2 — Matriz 8 bloqueos fail-closed de `modern-ci-aggregator`

Workflow: `.github/workflows/modern-ci-aggregator.yml` (R22 Frente D).
Baseline: `main@4414a4bd`.

## Matriz

| # | Escenario                                      | Clasificación en el agregador                                         | Resultado | Fuente                                                                 |
|---|-------------------------------------------------|-----------------------------------------------------------------------|-----------|------------------------------------------------------------------------|
| 1 | Check aplicable fallido                         | `failure \| cancelled \| timed_out \| action_required \| stale` -> `failed[]` | **FAIL** | `modern-ci-aggregator.yml` L244-247.                                   |
| 2 | Check aplicable ausente (missing)               | no appear en `check_runs` del SHA -> `missing[]`                      | **FAIL**  | L208-215 + L298 (timeout 30 min -> FAIL si missing persiste).          |
| 3 | Check cancelado (concurrency / manual)          | `conclusion: cancelled` matchea en el switch                           | **FAIL**  | L244.                                                                  |
| 4 | Infraestructura testing ausente (runner down)   | check nunca pasa de `status != completed` dentro de 30 min            | **FAIL**  | L298 timeout -> `exit 1` (no hay grace-period que convierta en PASS).  |
| 5 | Skip no justificado                             | solo `conclusion: skipped` cuenta OK si self-declared por workflow    | **OK selectivo** | L238-243 — la ausencia total NO se trata como skip.                |
| 6 | Resultado de otro SHA                           | API `check-runs` ya filtra por SHA, por diseño de GitHub              | **No puede ocurrir** | L189 `repos/.../commits/$SHA/check-runs`.                        |
| 7 | Resultado stale                                 | `stale` matchea en el switch de fallidos                               | **FAIL**  | L244.                                                                  |
| 8 | Checks nuevos relevantes no incorporados        | solo lo que esté en la lista `APPLICABLE` se espera; nuevos checks fuera de la lista NO bloquean. | **Limitación conocida** | L125-151. Mitigado por code review y por el paso 2 (si el nuevo workflow depende de un path en la lista, el old check con mismo nombre marca missing). |

## Validaciones adicionales R22 §8 heredadas

- Grace-period `GRACE_SECS=90` del pre-R21: ELIMINADO. La ausencia ya no se trata como skip. Si un check no aparece dentro del `MAX_SECS=30*60`, FAIL explícito.
- Timeout global aggregator: 35 minutos (`timeout-minutes: 35` + `MAX_SECS=30*60` margen).
- `IFS='|'` + `read -r -a NAMES`: soporta nombres con espacios (p. ej. `Playwright full (navigation + API-backed)`).

## Deadlocks evitados

- `pg-assertions` NO está en required directo (ver R23_RULESET_UPDATE_EJECUTADO.md §3). Si un PR no toca `packages/db/**`, el agregador no espera ese check. Esto evita que PRs que solo tocan docs se bloqueen para siempre.
- `Documentation safety` entra al applicable-set solo si el diff tiene `.md`.
- `F8 E2E Aggregator` entra solo con cambios en `packages/db/migrations/**`.

## Known limitation — escenario 8

Si alguien agrega un nuevo workflow con required-worthy checks (ej. nuevo `pg-replication-assertions.yml`) sin actualizar la lista hardcodeada en `modern-ci-aggregator.yml` L125-151, el aggregator NO lo espera. **Mitigación acumulada:**

1. Code review del PR que agrega el workflow: debe tocar `modern-ci-aggregator.yml` o justificar por qué no.
2. R23 hook anti-admin: no se puede force-mergear bypasseando el aggregator.
3. R23_POLITICA_INTEGRACION.md §4: "Verificar cada PR sobre su SHA correspondiente" incluye verificación de aggregator coverage.

Backlog: reemplazar la lista hardcodeada por `.github/ci-manifest.yml` leído por el aggregator + validado por `ci-manifest-lint` check. R23 lo deja como mejora continua, no bloqueante.

## Prueba de aplicabilidad en el PR R23 Frente D

El PR de este frente toca:

- `.claude/governance/settings-hooks-recommended.jsonc`
- `.claude/hooks/no-admin-merge.mjs`
- `archive/{backend,frontend}-new-20261202/package.json` (DELETE)
- `archive/{backend,frontend}-new-20261202/README.archive.md`
- `docs/r23/R23_*.md`

Applicable checks esperados en el agregador:
- `test`, `security-tests`, `functions-with-emulator`, `e2e-tests` (siempre aplicables).
- `Documentation safety` (porque tocamos `.md`).
- `modern-ci-aggregator` (siempre aplicable).

NO aplicables (path-filter fuera de lo tocado):
- `pg-assertions`, `pg-sap-outbox` (no `modern/packages/db/**`).
- `Playwright full`, `Integration Hono + PG 16`, `Security audit (modern/)`, `Lint + Typecheck + Test + Build (modern/)` (no `modern/**` tocado).
- `F8 E2E Aggregator` (no `modern/packages/db/migrations/**`).

Si cualquiera de los aplicables falla o missing -> aggregator FAIL -> ruleset bloquea el merge.
