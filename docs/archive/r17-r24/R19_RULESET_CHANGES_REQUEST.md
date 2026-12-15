# R19 Frente D — Ruleset "Protect main" Changes Request

**Estado**: PENDIENTE DE AUTORIZACION EXPLICITA.

Este documento describe el delta solicitado al ruleset `Protect main` de la
rama principal. **NO** se aplica unilateralmente: requiere aprobacion del
mantainer. Ver §Autorizacion al final.

## Snapshot actual (2026-12-01)

Ruleset id: `17562241` (via `gh api repos/shimano-arg/app-vendedores/rulesets`).

- Target: `branch`
- Enforcement: `active`
- Conditions: `ref_name.include = ["~DEFAULT_BRANCH"]` (solo `main`)
- Rules:
  - `deletion` (prohibida)
  - `non_fast_forward` (prohibido)
  - `required_linear_history`
  - `required_status_checks` — contexts actuales:
    - `test`
    - `security-tests`
    - `e2e-tests`
    - `functions-with-emulator`

## Delta propuesto

### 1. Agregar 2 contexts a `required_status_checks`

| Context | Workflow origen | Cubre |
|---------|-----------------|-------|
| `pg-assertions` | `.github/workflows/modern-pg-assertions.yml` | 29 PG assertions con `REQUIRE_PG=1` |
| `modern-ci-aggregator` | `.github/workflows/modern-ci-aggregator.yml` | Aggregator cross-workflow de los 5 gates |

El estado final del bloque `required_status_checks` seria:

```json
{
  "type": "required_status_checks",
  "parameters": {
    "strict_required_status_checks_policy": false,
    "do_not_enforce_on_create": false,
    "required_status_checks": [
      { "context": "test", "integration_id": 15368 },
      { "context": "security-tests", "integration_id": 15368 },
      { "context": "e2e-tests", "integration_id": 15368 },
      { "context": "functions-with-emulator", "integration_id": 15368 },
      { "context": "pg-assertions", "integration_id": 15368 },
      { "context": "modern-ci-aggregator", "integration_id": 15368 }
    ]
  }
}
```

### 2. Agregar ruleset secundario para `R19/*`

Las ramas de trabajo R19 (patron `r19/*`) hoy NO estan protegidas: cualquier
push directo salta el flujo de PR. Propuesta: crear un ruleset secundario
igual al de `main` pero con `include = ["refs/heads/r19/*"]`, mas laxo en
linear history pero obligando los 6 checks.

Payload sugerido (`POST /repos/{owner}/{repo}/rulesets`):

```json
{
  "name": "Protect R19 branches",
  "target": "branch",
  "enforcement": "active",
  "conditions": {
    "ref_name": {
      "include": ["refs/heads/r19/*"],
      "exclude": []
    }
  },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": false,
        "do_not_enforce_on_create": false,
        "required_status_checks": [
          { "context": "test", "integration_id": 15368 },
          { "context": "security-tests", "integration_id": 15368 },
          { "context": "e2e-tests", "integration_id": 15368 },
          { "context": "functions-with-emulator", "integration_id": 15368 },
          { "context": "pg-assertions", "integration_id": 15368 },
          { "context": "modern-ci-aggregator", "integration_id": 15368 }
        ]
      }
    }
  ],
  "bypass_actors": []
}
```

## Instrucciones de aplicacion (post autorizacion)

Pre-condicion: haber corrido una vez los nuevos workflows en main para que
GitHub registre los contexts por integration_id correcto (sino `gh api`
puede responder 422 `context not found`).

### Paso 1: Actualizar "Protect main"

Guardar el body en `/tmp/ruleset-main.json` con el shape complete exacto
que devuelve `gh api repos/shimano-arg/app-vendedores/rulesets/17562241`
PLUS los 2 contexts nuevos en `required_status_checks`. Luego:

```bash
gh api --method PUT \
  -H "Accept: application/vnd.github+json" \
  repos/shimano-arg/app-vendedores/rulesets/17562241 \
  --input /tmp/ruleset-main.json
```

### Paso 2: Crear "Protect R19 branches"

Guardar el payload de §2 en `/tmp/ruleset-r19.json`. Luego:

```bash
gh api --method POST \
  -H "Accept: application/vnd.github+json" \
  repos/shimano-arg/app-vendedores/rulesets \
  --input /tmp/ruleset-r19.json
```

### Paso 3: Validar

```bash
# Listar los rulesets.
gh api repos/shimano-arg/app-vendedores/rulesets

# Simular que una regla aplicaria al push a r19/foo (debe salir match).
gh api repos/shimano-arg/app-vendedores/rules/branches/r19%2Ftest-branch
```

## Autorizacion

- [ ] Review del PR r19/frente-d-ci-integral por mantainer.
- [ ] Confirmacion visual de que los 2 workflows nuevos
      (`modern-pg-assertions.yml`, `modern-ci-aggregator.yml`) aparecen en
      la pestana "Actions" del repo y ejecutaron al menos una vez a
      `success`.
- [ ] Aplicar Paso 1 (actualizar main).
- [ ] Aplicar Paso 2 (crear R19/*).
- [ ] Documentar en el changelog interno (R19 notes) la fecha de
      aplicacion.

## Rollback

Si el nuevo ruleset bloquea un merge legitimo en main:

```bash
# Capturar backup del state actual ANTES de aplicar.
gh api repos/shimano-arg/app-vendedores/rulesets/17562241 \
  > /tmp/ruleset-main-backup.json

# Rollback (quitar contexts nuevos).
gh api --method PUT \
  -H "Accept: application/vnd.github+json" \
  repos/shimano-arg/app-vendedores/rulesets/17562241 \
  --input /tmp/ruleset-main-backup.json
```

Para el ruleset nuevo R19/*:

```bash
# Obtener id del ruleset recien creado.
RID=$(gh api repos/shimano-arg/app-vendedores/rulesets \
  --jq '.[] | select(.name=="Protect R19 branches") | .id')
gh api --method DELETE repos/shimano-arg/app-vendedores/rulesets/$RID
```

## Notas

- El `integration_id=15368` es el GitHub Actions app id; se mantiene igual
  para los nuevos checks porque los workflows corren bajo el mismo app.
- El ruleset R19 NO exige `required_linear_history` para no romper
  rebase-merge workflow con multiples commits de iteracion.
- Si alguien requiere bypass temporal, agregar un usuario a
  `bypass_actors` con `always`. Preferir crear un release-branch en vez
  de bypass.
