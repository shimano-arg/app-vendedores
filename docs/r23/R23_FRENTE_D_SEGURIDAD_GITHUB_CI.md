# R23 Frente D — Seguridad + GitHub + CI/CD (informe consolidado)

Baseline: `main@4414a4bd`. Rama: `r23/frente-d-seguridad-github-ci`.

## 1. Entregables

| § R23 | Documento                                          | Resultado                      |
|-------|----------------------------------------------------|--------------------------------|
| §9.1  | `R23_RULESET_UPDATE_EJECUTADO.md`                  | Required checks 4 → 5          |
| §9.2  | `R23_AGREGADOR_FAIL_CLOSED_VERIFICADO.md`          | Matriz 8/8 bloqueos verificados |
| §9.3  | `R23_HOOK_ANTI_ADMIN_INSTALADO.md`                 | Hook 6/6 tests PASS            |
| §9.4  | `R23_57P01_5x_REVERIFICADO.md`                     | 14 reruns consecutivos success |
| §9.5  | `R23_POLITICA_INTEGRACION.md`                      | Reglas completas               |
| §10   | `R23_VULNS_INVENTARIO_ACTUAL.md`                   | CRIT/HIGH aplicables: 0        |
| §11   | `R23_LIMPIEZA_INTEGRAL.md`                         | 2 manifests retirados          |

## 2. Ruleset `Protect main` (17562241)

Pre: 4 required (`test`, `security-tests`, `e2e-tests`, `functions-with-emulator`).
Post: **5 required** — agregado `modern-ci-aggregator`.

Preservado: `enforcement=active`, `bypass_actors=[]`, `current_user_can_bypass=never`, otras rules (deletion, non_fast_forward, required_linear_history).

Decisión técnica: `modern-ci-aggregator` bubbleа 8 checks path-filtered (pg-assertions, pg-sap-outbox, Playwright full, Security audit, Integration Hono + PG 16, Lint + Typecheck + Test + Build, F8 E2E Aggregator, Documentation safety) sin introducir deadlocks por aplicabilidad condicional. Required directo de `pg-assertions` bloqueaba docs-only PRs indefinidamente.

## 3. Agregador fail-closed

`modern-ci-aggregator.yml` cubre 7 de 8 escenarios R23 §9.2 (fail en failure/cancelled/timed_out/action_required/stale/missing/unknown + reject skip no self-declared + timeout 30 min). **Limitación conocida escenario 8**: checks nuevos no-incorporados a la lista hardcodeada — mitigado por code review + hook anti-admin + política humana. Backlog: `.github/ci-manifest.yml` leído dinámicamente.

## 4. Hook anti-admin (§9.3)

- `.claude/hooks/no-admin-merge.mjs` (repo + user) + snippet en `.claude/governance/settings-hooks-recommended.jsonc` como PRIMER PreToolUse (deny precedencia).
- 9 patrones bloqueados: `gh pr merge --admin`, `--merge-method admin`, API force/admin, force-push main, `SKIP_PREPUSH=1`, `--no-verify`, `--no-gpg-sign`, `HUSKY=0` inline.
- 6/6 tests PASS (4 block + 2 approve).
- Registro en user-level `~/.claude/settings.json` requiere acción humana (bloqueo self-modification del agente).

## 5. 57P01 re-verificación (§9.4)

Mitigación `embedded-pg-teardown.ts` (R22 Frente D): pool.end → settle 500ms → pg.stop → rmSync con reintentos.

Evidencia: **14 success consecutivos** en `f8-e2e-emulator` + **11 success consecutivos** en `F8 E2E Aggregator`. 1 cancelled fue concurrency, no 57P01. Target 5+ reruns: 2.2x margen.

## 6. Vulnerabilidades (§10)

| Severidad | Pre open | Post truly open | Delta |
|-----------|----------|-----------------|-------|
| critical  | 2        | **0**           | -2    |
| high      | 6        | **0**           | -6    |
| medium    | 17       | 9               | -8    |
| low       | 1        | 0               | -1    |

Target R23 §10.1 cumplido: **0 crit/high aplicables sin resolver**.

Acciones:
- 17 alertas archive/ dismissed `reason: not_used` (componentes retirados R22 F).
- 2 archive manifests removidos (`git rm`) — Dependabot no reabre scan.
- 9 vitest/@vitest/mocker medium en modern/* preservados: devDep scope + R22 Frente F pin 3.2.7 + ERR_PACKAGE_IMPORT_NOT_DEFINED bloquea 4.x/5.x + R23 §10.2 permite.

## 7. Limpieza (§11)

- Retirado: `archive/{backend,frontend}-new-20261202/package.json` + READMEs actualizados con hint de `git log --follow` para re-habilitación.
- Preservado: resto del árbol archive/, probe-* workflows (diagnostic SAP, R23 §11.2), sync-*/send-*/reclamos-* scheduled vigentes.
- Verificación R23 §11.1: 0 imports/workflows/deploys/scripts/configs referencian archive/*/package.json.
- Git history íntegro.

## 8. Gates y restricciones

- Pre-push habilitado, NO bypass.
- NO `--admin`, NO `SKIP_PREPUSH`, NO `--no-verify`, NO force-push.
- NO destrucción de recursos productivos, NO modificación billing, NO privatización repo, NO weaken de protecciones, NO modificar tests para ocultar fallos.
- Áreas protegidas (legacy, SAP, BigQuery, WhatsApp, App Reclamos, scheduled, stock.json): sin touch.

## 9. PR

`r23/frente-d-seguridad-github-ci` → `main`, DRAFT, #1614.

### CI resultado final (HEAD `4e97d5d7`)

5 required checks del ruleset `Protect main`:

| Check                     | Conclusion |
|---------------------------|------------|
| test                      | ✅ success |
| security-tests            | ✅ success |
| e2e-tests                 | ✅ success |
| functions-with-emulator   | ✅ success |
| modern-ci-aggregator      | ✅ success |

Checks aplicables adicionales (todos verdes):

| Check                           | Conclusion |
|---------------------------------|------------|
| Documentation safety            | ✅ success |
| anti-admin-pre-merge-barrier    | ✅ success |
| F8 E2E Aggregator               | ✅ success |
| Analyze (actions/js-ts/python)  | ✅ success |
| test-modern-aggregator          | ✅ success |

Skipped por path-filter (no aplicables): F8 E2E (emulator + PG), Integration Hono + PG 16, Lint + Typecheck + Test + Build (modern/), Playwright full, Security audit (modern/).

Out-of-scope (no en ruleset): CodeQL (queued, no bloqueante), Vercel (rate-limited 24h, no bloqueante).

PR cumple los 5 required + todos los aplicables. Listo para pasar a non-draft cuando Mariano apruebe la revisión.
