# R21 Reconciliación H1G — Ruleset `Protect main`

**Fecha:** 2026-12-02
**Frente:** R21 Frente C §8
**Objetivo:** reconciliar la discrepancia H1G (R20 §6 cierre dice 2 checks
modernos a agregar, pero el payload documentado tenía 1).

---

## 1) Verificación del ID real del ruleset

Ejecutado 2026-12-02 (lectura; **no** modifica nada):

```bash
gh api repos/shimano-arg/app-vendedores/rulesets
```

Respuesta (resumen):

```json
[{
  "id": 17562241,
  "name": "Protect main",
  "target": "branch",
  "enforcement": "active"
}]
```

- **Un solo ruleset con `target: branch`.** No hay ambigüedad.
- **ID real:** `17562241` (coincide con el documentado en R20 §6).
- **`enforcement: active`** (no evaluate / no inactive).

Snapshot adicional:

```bash
gh api repos/shimano-arg/app-vendedores/rulesets/17562241 \
  | jq '.rules[] | select(.type=="required_status_checks") | .parameters.required_status_checks[].context'
```

Respuesta actual (4 required):

```
"test"
"security-tests"
"e2e-tests"
"functions-with-emulator"
```

**Estado actual:** los 4 legacy están required. Ningún check moderno
(`pg-assertions`, `modern-ci-aggregator`, `pg-sap-outbox`,
`Documentation safety`) es required todavía.

---

## 2) Discrepancia R20 — cierre dice 2, payload dice 1

En `R20_ACCIONES_HUMANAS_H1_H5_GITHUB.md`:

- **H1G.2 payload** (línea 75-94): lista exactamente 5 contexts:
  `test`, `security-tests`, `e2e-tests`, `functions-with-emulator`,
  `modern-ci-aggregator`. **UN check moderno.**
- **H1G.4 validación** (línea 99): "Esperado: 5 lineas (los 4 legacy +
  `modern-ci-aggregator`)". **Coherente con el payload.**
- Sin embargo, `R20_FRENTE_F_F4_VULNS.md` §H1-H5 diferenciadas línea 44
  dice: _"PATCH ruleset `Protect main` id literal 17562241 (§6)
  agregando `modern-ci-aggregator`, preservando 4 checks legacy..."_.
  **También 1 check.**
- La confusión viene de que `R20_FRENTE_B_CI_INTEGRAL.md` lista
  **`pg-assertions`** como "sí (ya es required)" en la tabla de gates,
  cuando en realidad **NO es required todavía** — solo pasa verde en
  CI. La columna "Required proposed" era aspiracional.

**Conclusión:** la discrepancia es un error de rotulación en la tabla
del informe B, no en el payload operativo. El ruleset actualmente tiene
4; H1G agrega 1 (`modern-ci-aggregator`). **Total post-H1G: 5.**

---

## 3) Reconciliación R21 — decisión

R21 §8 propone agregar **2 checks modernos** al ruleset, no solo 1.
Razones:

1. **`modern-ci-aggregator`**: fail-closed cross-workflow (R21
   §8-reescrito). Si este pasa, implica que los otros 4 workflows
   tocados (test-and-lint, modern-pg-assertions, docs-safety) también
   pasaron — redundante pero defensivo.
2. **`pg-assertions`**: valida 29 invariantes PG directamente. El
   aggregator los espera, pero si el aggregator se rompe por otra
   razón (ej. gh api timeout), el ruleset debe seguir cubriendo lo
   crítico. **Defensa en profundidad.**

No agregamos `pg-sap-outbox` ni `Documentation safety` porque:
- `pg-sap-outbox` es path-filtered (modern/**); si el PR no toca
  modern/, no corre. Marcarlo required bloquearía PRs puros de
  `functions/` o `apps/`.
- `Documentation safety` es útil pero no crítico. Lo dejamos como
  cubierto por el aggregator y revisable en R22.

---

## 4) Payload actualizado R21 — 2 checks modernos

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
        {"context": "pg-assertions", "integration_id": 15368},
        {"context": "modern-ci-aggregator", "integration_id": 15368}
      ]
    }}
  ]
}
```

Diff vs R20 payload: **+1 context** (`pg-assertions`). Total: 6.

---

## 5) Instrucciones paso a paso (humano)

**NO ejecutar automáticamente. Requiere OK del owner de release y
verificación de las precondiciones.**

### Precondiciones

- [ ] Owner de release ha confirmado en la tarea actual.
- [ ] `modern-ci-aggregator` tiene <3 fallos no-productivos en 7 días.
      Verificar via Checks tab en PR reciente (R20 PR #1555 verde).
- [ ] `pg-assertions` tiene <3 fallos no-productivos en 7 días.
      Verificar en la pestaña Actions del repo, workflow
      `modern-pg-assertions`.
- [ ] CI del PR actual (R21 Frente C) pasa los 2 checks que se van a
      agregar como required (meta-test).

### UI path (Settings → Rules → Rulesets → Protect main)

1. Navegar a:
   `https://github.com/shimano-arg/app-vendedores/settings/rules`
   Captura esperada: 1 ruleset activo, nombre "Protect main".
2. Click en "Protect main" → tab "Required status checks".
3. En "Status checks that are required", click **Add checks**.
4. Buscar y agregar:
   - `pg-assertions`
   - `modern-ci-aggregator`
5. **NO tocar**: `test`, `security-tests`, `e2e-tests`,
   `functions-with-emulator` (ya están).
6. **NO tocar**: rules `deletion`, `non_fast_forward`,
   `required_linear_history`.
7. **NO agregar**: ningún `bypass_actor`. La sección "Bypass list"
   debe quedar vacía.
8. Click **Save changes**.

### CLI path (equivalente, idempotente)

```bash
# 1. Snapshot pre-cambio.
gh api repos/shimano-arg/app-vendedores/rulesets/17562241 \
  > .tmp/ruleset-pre-r21.json

# 2. Preparar payload (el JSON de §4 arriba, guardado en payload.json).

# 3. Aplicar.
gh api -X PATCH repos/shimano-arg/app-vendedores/rulesets/17562241 \
  --input payload.json

# 4. Validar.
gh api repos/shimano-arg/app-vendedores/rulesets/17562241 \
  | jq '.rules[] | select(.type=="required_status_checks") | .parameters.required_status_checks[].context'
# Esperado: 6 líneas (4 legacy + pg-assertions + modern-ci-aggregator).

# 5. Smoke: abrir un PR noop (docs) y verificar en el tab "Checks"
#    que los 6 están listados como required.
```

### Rollback

Re-PATCH con `.tmp/ruleset-pre-r21.json` que tiene el snapshot original
(4 contexts).

### Invariantes que H1G no puede romper

- Los 4 contexts legacy siguen listados (`test`, `security-tests`,
  `e2e-tests`, `functions-with-emulator`).
- Las 3 rules estructurales siguen presentes (`deletion`,
  `non_fast_forward`, `required_linear_history`).
- `bypass_actors == []`.
- `current_user_can_bypass == "never"`.
- `enforcement == "active"`.

Si cualquiera falla, **rollback inmediato**.

---

## 6) Salida vs entrada

- **Entrada:** payload R20 con 5 contexts (1 moderno).
- **Salida:** payload R21 con 6 contexts (2 modernos).
- **No se ejecuta.** Solo se documenta y se entrega para OK del owner
  humano.
- **Trazabilidad:** este doc + snapshot JSON en `.tmp/`.
