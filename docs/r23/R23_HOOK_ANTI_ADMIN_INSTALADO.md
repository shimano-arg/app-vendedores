# R23 Frente D §9.3 — Hook anti-admin instalado

Hook preventivo `PreToolUse` de Claude Code que bloquea la emisión de comandos admin-bypass desde la CLI.

## 1. Archivos

- Script: `.claude/hooks/no-admin-merge.mjs` (repo-local, versionado).
- Mirror local user-scope: `C:\Users\shimano.sandbox\.claude\hooks\no-admin-merge.mjs`.
- Snippet de registro: `.claude/governance/settings-hooks-recommended.jsonc` — agregado como PRIMER hook del array `PreToolUse`.

El hook cumple el contrato Claude Code PreToolUse:

- Lee JSON de stdin con `tool_input.command`.
- Output stdout: `{"decision":"block"|"approve", "reason":"..."}`.
- Exit code `2` = bloquea (Claude Code muestra `reason` al operador).
- Exit code `0` = permite (silent-approve).

## 2. Patrones prohibidos (R22 §8 + R23 §9.3)

| # | Regex                                                                      | Qué bloquea                                            |
|---|----------------------------------------------------------------------------|---------------------------------------------------------|
| 1 | `\bgh\s+pr\s+merge\s+[^\|&;]*--admin\b`                                     | `gh pr merge --admin` (admin merge bypass)              |
| 2 | `\bgh\s+pr\s+merge\s+[^\|&;]*--merge-method\s+admin\b`                      | `gh pr merge --merge-method admin`                      |
| 3 | `\bgh\s+api\s+[^\|&;]*\/pulls\/\d+\/merge\b[^\|&;]*(force\|admin)`         | API merge force/admin                                   |
| 4 | `\bgit\s+push\s+[^\|&;]*(--force\|--force-with-lease\|\s-f)[^\|&;]*\borigin\s+main\b` | force-push a main                                    |
| 5 | reverse order del #4                                                       | idem (orden flags intercambiado)                        |
| 6 | `\bSKIP_PREPUSH\s*=\s*1\b[^\|&;]*\b(git\s+push\|gh\s+pr)`                  | bypass pre-push vía env var                             |
| 7 | `\bgit\s+(push\|commit)\s+[^\|&;]*--no-verify\b`                           | skip hooks git nativos                                  |
| 8 | `\bgit\s+commit\s+[^\|&;]*--no-gpg-sign\b`                                 | bypass signing (mod R23 §13)                            |
| 9 | `\bHUSKY\s*=\s*0\b[^\|&;]*\b(git\s+push\|git\s+commit\|gh\s+pr)`           | desactivar husky inline                                 |

El regex incluye la boundary `[^|&;]` para evitar matchear comandos previos en cadenas pipe/and/semi.

## 3. Verificación — 6 casos probados

```
=== TEST 1: debe BLOQUEAR (admin merge) ===
input:  {"tool_input":{"command":"gh pr merge 123 --admin --squash"}}
output: {"decision":"block","reason":"R23 Frente D hook: gh pr merge --admin prohibido ..."}
exit=2 ✓

=== TEST 2: debe BLOQUEAR (force push main) ===
input:  {"tool_input":{"command":"git push --force origin main"}}
output: {"decision":"block","reason":"R23 Frente D hook: Force-push a main prohibido ..."}
exit=2 ✓

=== TEST 3: debe BLOQUEAR (no-verify) ===
input:  {"tool_input":{"command":"git commit --no-verify -m foo"}}
output: {"decision":"block","reason":"R23 Frente D hook: --no-verify en git push/commit prohibido ..."}
exit=2 ✓

=== TEST 4: debe BLOQUEAR (SKIP_PREPUSH) ===
input:  {"tool_input":{"command":"SKIP_PREPUSH=1 git push origin feature"}}
output: {"decision":"block","reason":"R23 Frente D hook: SKIP_PREPUSH=1 inline prohibido ..."}
exit=2 ✓

=== TEST 5: debe PERMITIR (gh pr list) ===
input:  {"tool_input":{"command":"gh pr list --limit 5"}}
output: {"decision":"approve"}
exit=0 ✓

=== TEST 6: debe PERMITIR (git push normal) ===
input:  {"tool_input":{"command":"git push origin r23/frente-d-seguridad-github-ci"}}
output: {"decision":"approve"}
exit=0 ✓
```

6/6 PASS.

## 4. Registración en `.claude/settings.json`

El registro en el user-level `C:\Users\shimano.sandbox\.claude\settings.json` requiere modificación manual por parte del operador (Mariano). El agente Claude Code tiene bloqueo de self-modification del `settings.json` global.

**Snippet a aplicar en `~/.claude/settings.json` (merge al objeto raíz):**

```jsonc
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|PowerShell",
        "hooks": [
          {
            "type": "command",
            "command": "node C:\\Users\\shimano.sandbox\\.claude\\hooks\\no-admin-merge.mjs",
            "timeout": 3000
          }
        ]
      }
    ]
  }
}
```

**Alternativa recomendada (repo-local):** aplicar a `.claude/settings.json` del repo (no `.local.json`, para compartir con todo operador):

Ver `.claude/governance/settings-hooks-recommended.jsonc` — snippet actualizado por este PR R23 con el hook `no-admin-merge.mjs` como PRIMER hook (deny tiene precedencia).

Operación humana post-merge:

1. Backup del `.claude/settings.json` actual.
2. Merge del snippet de `.claude/governance/settings-hooks-recommended.jsonc` sobre el objeto `hooks`.
3. Commit en una PR separada de governance (fuera de este Frente D porque tocar `.claude/settings.json` requiere revisión humana extra por R11 fail-closed).

## 5. Integración con gobierno existente

El repo tiene dos hooks previos:

- `.claude/hooks/pre-tool-use-gate.ps1` (PR #1503) — valida R-01..R-05 (secret/dest/push/scope/branch).
- `.claude/hooks/pretool-r11-hardening.ps1` (PR #1505) — valida authorized:<id> + criticality.

El snippet R23 ubica `no-admin-merge.mjs` como PRIMER hook del array, antes de los dos PS1 existentes. Semántica Claude Code 2.1.x+:

- Si CUALQUIER hook devuelve `decision=block` -> el tool call se bloquea.
- Precedencia: deny gana sobre allow/silent.
- Fail-open en bugs internos de un hook: NO deja al proyecto sin reglas, porque cada hook es best-effort y los DENY explícitos se honran incluso si otros hooks fallan.

Las 3 capas son **complementarias**, no redundantes:

| Hook                       | Capa de defensa                                           |
|----------------------------|-----------------------------------------------------------|
| `no-admin-merge.mjs`       | Patrones de admin-bypass en commands (R22 §8 / R23 §9.3). |
| `pre-tool-use-gate.ps1`    | R-01..R-05: secret exposure, dest, push, scope, branch.    |
| `pretool-r11-hardening.ps1`| authorized:<id> por tarea + criticality R11.               |

## 6. Red de seguridad posterior

- `.github/workflows/anti-admin-pre-merge-barrier.yml` — pre-merge (labels / markers / commit-msg).
- `.github/workflows/anti-admin-merge-detector.yml` — post-merge (alerta si admin bypass).

Perder una capa no debe permitir bypass. Las 3 son activas, con owner diferente.

## 7. Policy ante bloqueo

Si un subagente/Claude intenta un comando prohibido y el hook bloquea:

1. Detener la operación en curso.
2. Escalar al operador humano (release-manager) vía mensaje de sesión.
3. **Nunca** bypassar vía `SKIP_HOOKS=1` ni editar `~/.claude/settings.json` para deshabilitar el hook.
4. Documentar en el PR el porqué del intento.
