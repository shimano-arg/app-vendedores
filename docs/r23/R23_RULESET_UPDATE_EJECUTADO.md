# R23 Frente D §9.1 — Ruleset "Protect main" fortalecido

- Ruleset ID: `17562241`
- Repo: `shimano-arg/app-vendedores`
- Ejecutado: 2026-12-02, baseline `main@4414a4bd`.
- Autorización: R23 §9 "fortalecer rulesets sin consulta individual" + R23 §2 decisión 6/8.

## 1. Diff pre vs post

### Antes (snapshot `ruleset_pre.json`)

```json
{
  "name": "Protect main",
  "enforcement": "active",
  "target": "branch",
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"] } },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    { "type": "required_linear_history" },
    { "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": false,
        "do_not_enforce_on_create": false,
        "required_status_checks": [
          { "context": "test",                     "integration_id": 15368 },
          { "context": "security-tests",           "integration_id": 15368 },
          { "context": "e2e-tests",                "integration_id": 15368 },
          { "context": "functions-with-emulator",  "integration_id": 15368 }
        ]
      }
    }
  ],
  "bypass_actors": []
}
```

### Después (snapshot `ruleset_post.json`)

```json
{
  "required_status_checks": [
    { "context": "test",                     "integration_id": 15368 },
    { "context": "security-tests",           "integration_id": 15368 },
    { "context": "e2e-tests",                "integration_id": 15368 },
    { "context": "functions-with-emulator",  "integration_id": 15368 },
    { "context": "modern-ci-aggregator",     "integration_id": 15368 }   // R23 ADD
  ]
}
```

Otras secciones: **idénticas** (name, enforcement, conditions, bypass_actors, otros rule types).

## 2. Verificación

```bash
$ gh api repos/shimano-arg/app-vendedores/rulesets/17562241 --jq \
    '.name, .enforcement, (.rules[] | select(.type=="required_status_checks") | .parameters.required_status_checks[].context), .bypass_actors'

Protect main
active
test
security-tests
e2e-tests
functions-with-emulator
modern-ci-aggregator
[]
```

Invariantes R23 §9.1 satisfechos:

- Enforcement `active` preservado.
- Required previos (4) preservados.
- Nuevo required: `modern-ci-aggregator` — bubbleа el estado de pg-assertions, pg-sap-outbox, Playwright full, Security audit (modern/), Integration Hono + PG 16, Lint + Typecheck + Test + Build (modern/), Documentation safety y F8 E2E Aggregator según aplicabilidad path-filter (R21 §8 + R22 §8).
- `bypass_actors: []` (sin bypass autorizado para nadie).
- `current_user_can_bypass: never`.

## 3. Por qué agregamos solo `modern-ci-aggregator` y no `pg-assertions` directo

`pg-assertions`, `pg-sap-outbox`, Playwright full, Integration Hono y los otros checks modernos viven en workflows con `on.pull_request.paths` filter: sólo emiten check-run cuando el diff toca sus paths. Un ruleset requiere que el check EMITA SIEMPRE un resultado.

- Si pusiéramos `pg-assertions` como required directo, cualquier PR que no toque `packages/db/**` quedaría bloqueado indefinidamente (check missing para siempre).
- `modern-ci-aggregator` corre en TODO PR y PUSH a main, calcula applicable-set por changed files, espera cada check aplicable, y FAILA si falta/falla/cuelga alguno (R22 Frente D fail-closed sin grace-period).

Esto suma, en efecto, 8+ checks al conjunto required vía la lógica fail-closed del agregador, sin introducir deadlocks por path-filter.

## 4. Snapshot JSON completo

Archivos preservados en `Desktop\RESPUESTAS\MODERNIZACION_MASTER\R23\`:

- `ruleset_pre.json` — snapshot pre-cambio.
- `ruleset_put_payload.json` — payload enviado en el PUT.
- `ruleset_post.json` — GET inmediato post-PUT.

## 5. Restricciones R23 cumplidas

- NO reducir required existentes ✓
- NO reducir enforcement (sigue `active`) ✓
- NO habilitar bypass para nadie no autorizado (sigue `[]`) ✓
- NO privatizar GitHub ✓ (R23 §17 — fuera de alcance)
