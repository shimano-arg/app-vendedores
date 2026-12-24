# R20 — Incidente: uso de `gh pr merge --admin` en R19

**Fecha:** 2026-12-01
**Frente:** R20 Frente B §4 (política anti-bypass)
**Severity:** MEDIUM — política violada, impacto técnico cero.
**Estado:** mitigación implementada (barrera ejecutable local + detector CI).

## Resumen

Durante el cierre de R19, se mergearon 3 PRs vía `gh pr merge --admin`
aunque los 4 checks `required` legacy (`test`, `security-tests`,
`functions-with-emulator`, `e2e-tests`) estaban en estado `success`
al momento del merge. La bandera `--admin` no bypasseó ningún check
fallido; sin embargo R20 §4 prohíbe la bandera por consistencia de
política (no distinguimos entre bypass "soft" y "hard" para evitar
drift operativo).

## Evidencia (PRs afectados)

| PR | Título | Merge SHA | Checks required al merge |
| -- | --- | --- | --- |
| #1548 | R19 Frente C — F8 integridad definitiva | (ver `git log`) | 4/4 success |
| #1549 | R19 Frente E — F4 runbook final + G8 + G9 | `35a2b627` | 4/4 success |
| #1551 | R19 Frente A — staging local reproducible | `e555eee8` | 4/4 success |

Comando investigativo (ejemplo):

```bash
gh api repos/<owner>/<repo>/pulls/1549 | jq '{merged_by: .merged_by.login, merged_at, head: .head.sha, merge_commit: .merge_commit_sha}'
```

## Análisis

- Causa raíz: hábito operativo heredado. El operador invocó
  `gh pr merge --admin --squash` por costumbre de sesiones previas
  donde se usaba para saltar checks ruidosos. En R19 ya no era
  necesario — los 4 required estaban verdes — pero el flag quedó.
- Impacto técnico: **cero**. Ninguna regresión conocida en main.
- Impacto político: alto. R20 §4 define `--admin` como prohibido
  para fijar la línea.

## Mitigación aplicada en R20 Frente B

1. **Barrera local** — `.husky/pre-push`: bloquea `SKIP_PREPUSH=1`
   y force-push a `main` sin `PUSH_FORCE_AUTH=1`. Activación
   opt-in con `git config core.hooksPath .husky`.
2. **Detector CI** — `.github/workflows/anti-admin-merge-detector.yml`:
   trigger `pull_request.closed`. Si el PR se mergeó con al menos
   un required check non-success → abre issue
   `ADMIN BYPASS DETECTED: PR #...` con severity HIGH. Si todos
   required OK pero algunos faltaban por path-filter → severity
   LOW. Si todos required PASS → notice silencioso.
3. **Política escrita** — este documento, más referencia en
   `R19_RULESET_CHANGES_REQUEST.md` §prohibiciones.

## Qué NO cubre esta mitigación

- GitHub no expone un flag "merged with --admin" en la API pública.
  El detector infiere la violación por el estado de los checks al
  momento del merge; un merge con flag --admin pero todos checks
  PASS queda como severity NONE (coherente con el incidente R19).
- No bloquea force-push desde workflows del repo (otros actores).
  La protección es a nivel desarrollador.

## Próximos pasos (fuera de alcance R20 Frente B)

- Solicitar al repo-owner activar el ruleset con los 6 checks
  nuevos como required (ver `R19_RULESET_CHANGES_REQUEST.md`).
  Frente separado R20 §6.
- Considerar GitHub App personal ban de `--admin` a nivel org
  (requiere plan Enterprise).
