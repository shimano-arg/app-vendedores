# R20 Acciones Humanas H1-H5 — GitHub

**Fecha:** 2026-12-01
**Frente:** R20 Frente F §13
**Alcance:** ajustes sobre el ruleset "Protect main" y la política de PR.
**Ejecutor:** repo admin. Claude Code NO ejecuta.
**Diferenciación:** este doc es GitHub only. Firebase vive en
`R20_ACCIONES_HUMANAS_H1_H5_FIREBASE.md`; el consolidado R19 en
`R20_ACCIONES_HUMANAS_H1_H5_R19.md`.

---

## Estado actual del ruleset (verificado 2026-12-01)

Fuente: `gh api repos/shimano-arg/app-vendedores/rulesets/17562241`.

| Campo | Valor |
|------|------|
| `id` | **17562241** |
| `name` | `Protect main` |
| `target` | `branch` |
| `enforcement` | `active` |
| `ref_name.include` | `~DEFAULT_BRANCH` (solo `main`) |
| `bypass_actors` | `[]` (vacío) |
| `current_user_can_bypass` | `never` |

Rules presentes:

1. `deletion` (no borrar `main`).
2. `non_fast_forward` (no force-push).
3. `required_linear_history` (merge con rebase/squash).
4. `required_status_checks` con **4 contexts** activos:
   - `test`
   - `security-tests`
   - `e2e-tests`
   - `functions-with-emulator`

Parámetros: `strict_required_status_checks_policy: false`,
`do_not_enforce_on_create: false`.

**Observación R20 §6:** el ID real (`17562241`) difiere del placeholder usado
en docs R18 (`<ID>`). Cualquier `gh api` contra el ruleset debe usar este ID
literal.

---

## Resumen de gates (H1-H5 GitHub)

| Gate | Acción propuesta | Riesgo | Reversible |
|------|------------------|--------|-----------|
| H1G | Agregar checks modernos a `required_status_checks` | medio | sí |
| H2G | Verificar ID literal del ruleset antes de PATCH | nulo (read) | n/a |
| H3G | Preservar los 4 checks legacy + 3 rules estructurales | — | — |
| H4G | Evaluar incluir `modern-ci-aggregator` o `f8-e2e-aggregator` | bajo | sí |
| H5G | **NO** crear ruleset secundario `R19/*` sin necesidad | — | — |

---

## H1G — Agregar checks modernos al ruleset "Protect main"

**Objetivo:** subir el piso de CI exigiendo que el aggregator moderno pase
antes de mergear a `main`.

**NO ejecutar si:**
- `modern-ci-aggregator` ha fallado > 3 veces en los últimos 7 días por
  causa no-productiva (flakes); abrir ticket de fix primero.
- El owner de release NO ha confirmado en la tarea actual.

Pasos (API, idempotentes):

- [ ] H1G.1 `gh api repos/shimano-arg/app-vendedores/rulesets/17562241`
      y archivar la respuesta.
- [ ] H1G.2 Preparar el PATCH JSON agregando **sin remover** los contexts
      actuales:
      ```json
      {
        "rules": [
          {"type": "deletion"},
          {"type": "non_fast_forward"},
          {"type": "required_linear_history"},
          {"type": "required_status_checks", "parameters": {
            "strict_required_status_checks_policy": false,
            "do_not_enforce_on_create": false,
            "required_status_checks": [
              {"context": "test", "integration_id": 15368},
              {"context": "security-tests", "integration_id": 15368},
              {"context": "e2e-tests", "integration_id": 15368},
              {"context": "functions-with-emulator", "integration_id": 15368},
              {"context": "modern-ci-aggregator", "integration_id": 15368}
            ]
          }}
        ]
      }
      ```
- [ ] H1G.3 `gh api -X PATCH repos/shimano-arg/app-vendedores/rulesets/17562241
      --input <payload.json>`.
- [ ] H1G.4 Validar: `gh api repos/shimano-arg/app-vendedores/rulesets/17562241
      | jq '.rules[] | select(.type=="required_status_checks") | .parameters.required_status_checks[].context'`.
      Esperado: 5 lineas (los 4 legacy + `modern-ci-aggregator`).
- [ ] H1G.5 Smoke: abrir un PR noop (docs). El tab Checks debe mostrar
      `modern-ci-aggregator` como required.

**Rollback:** re-PATCH con la lista original (4 contexts).

**NO modificar:** `deletion`, `non_fast_forward`, `required_linear_history`.
**NO agregar** `bypass_actors`.
**NO poner** `enforcement: evaluate` como "beta" — ya está `active`.

---

## H2G — Verificar ID literal del ruleset antes de PATCH

Lectura obligatoria antes de cualquier H1G. El ID puede cambiar si un admin
recrea el ruleset con otro nombre.

- [ ] H2G.1 `gh api repos/shimano-arg/app-vendedores/rulesets`.
- [ ] H2G.2 Verificar que **solo existe uno** con `name: "Protect main"` y
      `target: branch`.
- [ ] H2G.3 Confirmar `id == 17562241`. Si cambió, actualizar en este doc +
      cualquier automatización que lo referencie.
- [ ] H2G.4 Si hay más de uno con target `branch` → **NO ejecutar H1G**.
      Pedir aclaración al owner.

---

## H3G — Preservar 4 required + 3 rules estructurales + bypass vacío

Invariantes que H1G no puede romper. Verificación post-PATCH:

- [ ] H3G.1 Los 4 contexts legacy (`test`, `security-tests`, `e2e-tests`,
      `functions-with-emulator`) siguen listados.
- [ ] H3G.2 `deletion` presente.
- [ ] H3G.3 `non_fast_forward` presente.
- [ ] H3G.4 `required_linear_history` presente.
- [ ] H3G.5 `bypass_actors == []`.
- [ ] H3G.6 `current_user_can_bypass == "never"`.
- [ ] H3G.7 `ref_name.include` contiene `~DEFAULT_BRANCH` y nada más.

Si cualquier check falla, **rollback inmediato** con el JSON pre-PATCH.

---

## H4G — Evaluar incluir aggregator modern y f8-e2e

El repo expone dos aggregators existentes:

- `modern-ci-aggregator` (R19 Frente D): valida `test`,
  `security-tests`, `functions-with-emulator`, `e2e-tests`,
  `pg-assertions` cross-workflow.
- `f8-e2e-emulator` (R18 Frente C): escenarios F8 contra emulador.

**Recomendación R20:** incorporar **solo** `modern-ci-aggregator`. Razones:

1. Evita doble conteo del mismo `e2e-tests`.
2. Reduce la superficie de "flaky required check".
3. `f8-e2e-emulator` queda como check opcional informativo.

Decisión del owner:

- [ ] H4G.1 Confirmar que `modern-ci-aggregator` corrió verde en las últimas
      10 corridas no-forzadas.
- [ ] H4G.2 Decidir si se incluye también `f8-e2e-emulator` como required.
      **Default: NO.**
- [ ] H4G.3 Documentar la decisión en el mensaje del PATCH commit (no en
      este doc).

---

## H5G — NO crear ruleset secundario "R19/*" sin necesidad

El plan R19 §`RULESET_CHANGES_REQUEST.md` propone un segundo ruleset para
`r19/*` branches. R20 cierra esa puerta por default:

- Las ramas `r19/*` y `r20/*` ya heredan el push gate de `main` solo cuando
  intentan mergear vía PR. Un segundo ruleset agrega superficie y no
  aporta protección adicional.
- **Decisión R20:** NO crear ruleset secundario.

Si el owner decide crearlo más adelante, el mínimo es:
- `enforcement: evaluate` primero (no `active`).
- `ref_name.include: ["r19/*", "r20/*"]`.
- Reutilizar los mismos 5 contexts; NO permitir bypass.
- Documentar primero el impacto en tiempos de PR.

**Hoy:** sin cambios. Un único ruleset "Protect main" es suficiente.

---

## Qué NO está en este documento

- Reglas de PR template (viven en `.github/pull_request_template.md`).
- Configuración de CODEOWNERS.
- Branch protection "classic" — ya migrado a rulesets (fuente de verdad).
- Workflow dispatch permissions.
- Secrets de Actions (están en Settings → Secrets, fuera de este scope).
