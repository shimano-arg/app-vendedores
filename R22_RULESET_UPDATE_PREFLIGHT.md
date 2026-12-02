# R22 Frente D — Ruleset update preflight (NO aplicar hasta operatividad)

Documento de preparación. Lista los pasos para incorporar
`pg-assertions` y `modern-ci-aggregator` como required status checks del
branch protection ruleset. **No se ejecuta en este PR**.

## 1. Preflight — operatividad verificada

Antes de aplicar el cambio al ruleset:

- [ ] Los últimos 5 workflow runs de `modern-pg-assertions.yml` deben
      emitir resultado (success/failure/skipped-por-path) en PR y en push
      a main. No pueden quedar en estado "neutral/pending" indefinido.
      - Verificación CLI:
        ```bash
        gh run list \
          --workflow=modern-pg-assertions.yml \
          --limit=5 \
          --json databaseId,status,conclusion,event,headBranch
        ```
      - Criterio PASS: cada run con `status=completed` y `conclusion ∈
        {success, failure, skipped}`. Ninguna `null` ni `cancelled`
        espurio.

- [ ] Los últimos 5 runs de `modern-ci-aggregator.yml` deben idem.
      - Verificación CLI:
        ```bash
        gh run list \
          --workflow=modern-ci-aggregator.yml \
          --limit=5 \
          --json databaseId,status,conclusion,event,headBranch
        ```

- [ ] Un run representativo del aggregator en un PR que toca `modern/`
      debe listar en el log los 8+ checks aplicables con
      `expected | actual | reason`. El contrato del log se cumple cuando
      cada check queda con `actual ∈ {success, skipped(self-declared)}`
      y ninguno `missing`.

- [ ] Verificar que el PR actual (R22 Frente D) pase el aggregator
      end-to-end antes de proponer el cambio.

Si cualquiera de las anteriores queda en estado inconsistente → **no
aplicar el update del ruleset**. Documentar el bloqueo y abrir issue de
seguimiento.

## 2. Payload — agregar checks required

Dos checks nuevos a sumar a la lista existente:

- `pg-assertions` (del workflow `modern-pg-assertions.yml`).
- `modern-ci-aggregator` (del workflow `modern-ci-aggregator.yml`).

### 2.1. Vía API `gh` (preferido, auditable)

```bash
# 1. Obtener el ruleset actual (replace RULESET_ID según corresponda).
gh api \
  "repos/${OWNER}/${REPO}/rulesets/${RULESET_ID}" \
  --jq '.rules[] | select(.type=="required_status_checks")'

# 2. Payload de update (JSON).
cat > /tmp/ruleset-update.json <<'JSON'
{
  "rules": [
    {
      "type": "required_status_checks",
      "parameters": {
        "required_status_checks": [
          { "context": "test" },
          { "context": "security-tests" },
          { "context": "functions-with-emulator" },
          { "context": "e2e-tests" },
          { "context": "pg-assertions" },
          { "context": "modern-ci-aggregator" }
        ],
        "strict_required_status_checks_policy": true
      }
    }
  ]
}
JSON

# 3. Aplicar via PATCH.
gh api \
  --method PATCH \
  "repos/${OWNER}/${REPO}/rulesets/${RULESET_ID}" \
  --input /tmp/ruleset-update.json
```

### 2.2. Vía UI (alternativa)

1. Ir a `Settings > Rules > Rulesets` del repo.
2. Editar el ruleset de protección de `main`.
3. En "Require status checks to pass before merging" agregar:
   - `pg-assertions`
   - `modern-ci-aggregator`
4. Mantener habilitado "Require branches to be up to date before merging".
5. Guardar.

Nota: el flujo UI deja audit trail en `settings_logs`; igualmente se
sugiere CLI por idempotencia.

## 3. Rollback

Si tras aplicar el cambio observamos que PRs legítimos quedan bloqueados
por checks que no emiten resultado (p.ej. runner outage GitHub):

```bash
# Remover los dos checks nuevos restaurando payload previo.
gh api \
  --method PATCH \
  "repos/${OWNER}/${REPO}/rulesets/${RULESET_ID}" \
  --input /tmp/ruleset-pre-r22.json  # snapshot pre-update
```

Para la ventana de rollback NO usar `--admin` en merges. Si una
emergencia lo requiere, abrir issue de release documentando el evento
(§ R22 §8 complemento barrera anti-admin).

## 4. Preservar: barrera anti-admin complementaria

El ruleset NO puede por diseño evitar bypass admin si el actor tiene
permisos de `repo-admin`. Por eso la defensa en profundidad se mantiene
en dos niveles:

1. **Ruleset** (este documento): bloquea merge normal.
2. **Claude Code hook** (`R22_CLAUDE_CODE_NO_ADMIN_HOOK.md`): previene
   que subagentes emitan `gh pr merge --admin` desde la CLI.
3. **Detector post-merge** (`anti-admin-merge-detector.yml`): alerta si
   un merge admin llegó a pasar.

Las tres capas son independientes; perder una no debe permitir bypass.

## 5. Checklist final previo a aplicar

- [ ] Preflight § 1 PASS en 5 runs.
- [ ] Review humano del payload § 2.
- [ ] Snapshot previo del ruleset guardado (`ruleset-pre-r22.json`).
- [ ] Ventana de rollback planificada (horas de baja actividad).
- [ ] Notificación al canal release `#releases`.
- [ ] PR R22 Frente D mergeado con todos los checks aplicables en verde.

**No aplicar antes de completar los 6 checks arriba.**
