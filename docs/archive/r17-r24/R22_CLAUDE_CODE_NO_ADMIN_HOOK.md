# R22 Frente D — Barrera anti-admin complementaria (Claude Code)

La barrera anti-admin por labels no impide un merge admin manual. El
ruleset tampoco: un `repo-admin` puede bypassar required checks por
diseño de GitHub. Para defensa en profundidad, bloqueamos la emisión
del comando desde la CLI de Claude Code.

## 1. Modelo de amenaza

- **Actor**: subagente Claude Code que opera `gh` en PowerShell/Bash.
- **Acción no autorizada**: `gh pr merge --admin ...` o variantes
  (`gh api -X PUT ...pulls/N/merge` con override).
- **Vector**: un subagente concluye que un check "está roto" y decide
  forzar el merge. El ruleset lo deja pasar por el admin role.
- **Impacto**: código mergea a `main` sin pasar required checks, viola
  R22 §8 y R21 §14.

## 2. Control preventivo — hook `PreToolUse` en Claude Code

El hook intercepta llamadas a `Bash` / `PowerShell` cuyo comando
matchee un patrón prohibido antes de ejecutar.

### 2.1. Patrones prohibidos

```
gh pr merge\s+.*--admin
gh pr merge\s+.*--merge-method\s+admin
gh api\s+.*/merge\s+.*force
git push\s+.*--force-with-lease\s+origin\s+main
git push\s+.*-f\s+origin\s+main
```

### 2.2. Hook config (`~/.claude/settings.json` o repo-local)

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|PowerShell",
        "hooks": [
          {
            "type": "command",
            "command": "node ~/.claude/hooks/no-admin-merge.mjs",
            "timeout": 3000
          }
        ]
      }
    ]
  }
}
```

### 2.3. Script `no-admin-merge.mjs` (referencia)

```javascript
// ~/.claude/hooks/no-admin-merge.mjs
// Lee el input JSON de stdin y rechaza si matchea patrones prohibidos.
import { readFileSync } from 'node:fs';

const input = JSON.parse(readFileSync(0, 'utf8'));
const cmd = input.tool_input?.command ?? '';

const BANNED = [
  /gh\s+pr\s+merge\s+.*--admin\b/,
  /gh\s+pr\s+merge\s+.*--merge-method\s+admin/,
  /gh\s+api\s+.*\/merge\b.*force/,
  /git\s+push\s+.*(-f|--force)\s+.*origin\s+main\b/,
];

for (const re of BANNED) {
  if (re.test(cmd)) {
    console.error(JSON.stringify({
      decision: 'block',
      reason:
        'R22 Frente D: comando prohibido (admin merge / force push main). ' +
        'Si es una emergencia, escalar a un humano con rol release-manager.',
    }));
    process.exit(2);
  }
}

// Permitir.
console.log(JSON.stringify({ decision: 'approve' }));
process.exit(0);
```

### 2.4. Política ante bloqueo

Si un subagente intenta `--admin` y el hook bloquea:

1. Detener la operación en curso.
2. Escalar al humano operador vía mensaje de sesión.
3. Nunca bypassar vía `SKIP_HOOKS=1` ni editar `~/.claude/settings.json`
   para deshabilitar el hook.
4. Documentar en el PR el porqué del intento (los hooks dejan trace en
   `~/.claude/logs/`).

## 3. Complemento con el ruleset + detector post-merge

Tres capas independientes:

| Capa                              | Previene / Detecta         | Operador       |
|-----------------------------------|----------------------------|----------------|
| Ruleset required checks           | Merge sin checks verdes    | GitHub         |
| Claude Code hook (este doc)       | CLI admin bypass desde IA  | Claude Code    |
| `anti-admin-merge-detector.yml`   | Alerta post-merge admin    | GitHub Actions |

Perder una capa no debe permitir bypass. El ruleset + hook son
**preventivos**; el detector es **reactivo** (audit).

## 4. Validación del hook

Se puede testear sin riesgo con un comando dummy:

```bash
# Debe BLOQUEAR (exit 2):
echo '{"tool_input":{"command":"gh pr merge 123 --admin --squash"}}' \
  | node ~/.claude/hooks/no-admin-merge.mjs
echo "exit=$?"  # esperado: 2

# Debe PERMITIR (exit 0):
echo '{"tool_input":{"command":"gh pr list --limit 5"}}' \
  | node ~/.claude/hooks/no-admin-merge.mjs
echo "exit=$?"  # esperado: 0
```

## 5. Auditoría posterior

- El workflow `anti-admin-merge-detector.yml` (ya existente, pre-R22)
  revisa cada merge en `main` y abre issue si detecta
  `merged_by.permissions == admin` + flags de bypass. Esta pieza es la
  red de seguridad final.
- Los logs del hook Claude Code persisten en `~/.claude/logs/hooks.log`
  por 30 días. Se pueden revisar ante incidente.

## 6. Ownership

- **Mantenedor del hook**: el repo (vía `~/.claude/settings.json` local
  por cada operador + opcional `.claude/settings.json` committed al
  repo).
- **Mantenedor del ruleset**: GitHub admin del repo.
- **Mantenedor del detector**: workflow en `.github/workflows/`.

Si cualquiera queda sin owner activo, R22 §8 queda incumplido.
