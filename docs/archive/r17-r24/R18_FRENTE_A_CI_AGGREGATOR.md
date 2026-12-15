# R18 Frente A — Modern CI Aggregator readiness

Baseline: `origin/main@9fd0dca8`
Rama: `feat/r18-frente-a-security-20261201`

## §4 Contexto

R18 §3: "Preparar modern CI aggregator como check obligatorio compatible
con PRs legacy, sin modificar unilateralmente ruleset."
R18 §4: "sin modificar unilateralmente ruleset" (vía `gh api`).

El workflow `test-modern.yml` ya contiene el job `modern-ci-aggregator`
con la semántica correcta (verificada 2026-12-01). Este doc:

1. Confirma que la semántica del aggregator es compatible con PRs legacy.
2. Entrega las instrucciones que **Mariano** debe ejecutar manualmente en
   la UI de GitHub Branch Protection Rules para promoverlo a required check.
3. NO toca el ruleset vía automation.

## Verificación de semántica del aggregator (ya implementada)

Archivo: `.github/workflows/test-modern.yml` líneas 468-562.

```yaml
jobs:
  modern-ci-aggregator:
    name: Modern CI Aggregator
    needs:
      - detect-changes
      - lint-typecheck-test-build
      - integration-hono-pg
      - playwright-full
      - security-audit
    if: always()
```

### Caso 1: PR tocando `modern/`

Ruta: `detect-changes` emite `has_modern_changes=true` → 4 jobs corren →
aggregator evalúa `needs.*.result` y falla si alguno no es `success`.

Resultado esperado: aggregator refleja estado real de modern/.

### Caso 2: PR legacy (no toca `modern/`)

Ruta: `detect-changes` emite `has_modern_changes=false` → 4 jobs se
skippean por su `if:` → aggregator detecta `HAS_MODERN=false` y retorna
exit 0 con mensaje "Sin cambios en modern/: aggregator PASS trivial."

Resultado esperado: aggregator reporta `success` sin bloquear.

Snippet relevante (workflow líneas 517-524):

```bash
if [ "$HAS_MODERN" = "false" ]; then
  # ... validación opcional de skipped ...
  echo "Sin cambios en modern/: aggregator PASS trivial."
  exit 0
fi
```

**Confirmado**: el aggregator es seguro como required check para PRs
legacy; la señal verde proviene del skip-but-pass, no de omitir el
workflow en el evento `pull_request`.

## Jobs cubiertos por el aggregator

| Job                              | Rol                                                | Skip legacy |
|----------------------------------|----------------------------------------------------|-------------|
| `lint-typecheck-test-build`      | Build + 688 unit tests modern                      | Sí          |
| `integration-hono-pg`            | PG16 service + migraciones + 13 integration tests  | Sí          |
| `playwright-full`                | Smoke + navigation Playwright con API real         | Sí          |
| `security-audit`                 | `pnpm audit --prod` HIGH+CRIT=0 obligatorio        | Sí          |

`detect-changes` es dependencia obligatoria (siempre corre). Si falla, el
aggregator también falla (líneas 512-515).

## Precondición desbloqueada por R18 Frente A

Antes de este PR, el aggregator en PRs modern/ estaba fallando por:

1. **`security-audit`**: tinypool CRIT + vitest CRIT + vite HIGH en el
   lockfile. Imposible de pasar sin bajar threshold o allowlist.
2. **`lint-typecheck-test-build`**: flake `pg-end-to-end.test.ts` 57P01
   (ver fix en el mismo PR).

Con R18 Frente A:

1. `security-audit --prod` → 0/0/0/0.
2. Test PG → 10/10 runs locales sin flake.

El aggregator queda listo para promoción.

## Plan de promoción (acción humana, no automatizable)

### Paso 1 — Verificar PR de este branch

Antes de tocar el ruleset, el PR `feat/r18-frente-a-security-20261201`
debe pasar el aggregator en su propio CI. Esto prueba el camino "con
cambios en modern/".

### Paso 2 — Verificar un PR legacy

Esperar a que un PR que **no** toca `modern/` corra y confirmar que el
aggregator reporta success trivial. Si no hay candidato, cualquier PR
abierto puede servir. R18 §3 exige esta validación antes del Paso 3.

### Paso 3 — UI Branch Protection (manual, Mariano ejecuta)

Ruta: Settings → Rules → Rulesets → `main` (o el ruleset que incluye
`main`) → Edit.

Dentro de "Require status checks to pass before merging":

- Add required status check: `Modern CI Aggregator`
- No marcar el resto de jobs individuales de `test-modern.yml` como
  required (solo el aggregator).

Guardar los cambios.

### Paso 4 — Verificar

Abrir un PR cualquiera; confirmar que `Modern CI Aggregator` aparece como
required check y que el PR no se puede mergear si el aggregator falla.

## Rollback

Si el aggregator genera falsos negativos (jobs skippean cuando no
deberían), se puede:

1. Quitar el check como required desde el mismo settings UI (reversible).
2. Mantener los 4 required checks legacy actuales (test, security-tests,
   functions-with-emulator, e2e-tests).
3. Investigar el `if:` del job que falló el gate; probablemente el
   `detect-changes` tiene un path pattern incompleto.

## Qué NO se toca en este PR

- `.github/workflows/test-modern.yml`: la lógica ya es correcta; no hay
  commits a este archivo.
- Ruleset vía `gh api`: R18 §4 explícito.
- Checks required actuales: R13 §8 explícito.
