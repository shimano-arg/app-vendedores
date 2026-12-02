#!/usr/bin/env node
// R23 Frente D §9.3 — Hook preventivo anti-admin / anti-bypass para Claude Code.
// Instalado desde R22_CLAUDE_CODE_NO_ADMIN_HOOK.md y ampliado en R23 §9.3.
//
// Lee stdin (JSON del PreToolUse hook) y bloquea si el comando matchea un
// patrón prohibido. Exit code:
//   - 0: permitir.
//   - 2: bloquear (Claude Code muestra el `reason` al operador).
//
// Patrones bloqueados (defensa en profundidad, R22 + R23):
//   * gh pr merge con `--admin` (admin merge CLI bypass).
//   * gh pr merge con `--merge-method admin`.
//   * gh api .../pulls/<n>/merge forzado.
//   * git push --force / -f a main (force-push protección rama).
//   * git push --force-with-lease a main.
//   * SKIP_PREPUSH=1 inline en git / gh.
//   * --no-verify en git commit / push.
//   * --no-gpg-sign usado como bypass (combinado con push/commit).
//   * HUSKY=0 inline (desactiva pre-push hook).
//
// Política ante bloqueo (R22 §2.4 / R23 §9.3):
//   1. Detener la operación en curso.
//   2. Escalar al humano operador.
//   3. Nunca bypassar vía SKIP_HOOKS=1 ni editar settings.json para
//      deshabilitar este hook.

import { readFileSync } from 'node:fs';

let input;
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}');
} catch {
  // Entrada vacía o inválida: no bloqueamos (el hook debe ser safe-by-default
  // ante ruido). Logging mínimo.
  process.exit(0);
}

const cmd = input?.tool_input?.command ?? '';
if (!cmd || typeof cmd !== 'string') {
  process.exit(0);
}

// Reglas: cada entrada tiene `re` (RegExp) + `reason` (mensaje al operador).
const BANNED = [
  {
    re: /\bgh\s+pr\s+merge\s+[^|&;]*--admin\b/i,
    reason: 'gh pr merge --admin prohibido (R22 §8 / R23 §9.3). Admin bypass salta required checks.',
  },
  {
    re: /\bgh\s+pr\s+merge\s+[^|&;]*--merge-method\s+admin\b/i,
    reason: 'gh pr merge --merge-method admin prohibido (R22 §8 / R23 §9.3).',
  },
  {
    re: /\bgh\s+api\s+[^|&;]*\/pulls\/\d+\/merge\b[^|&;]*(force|admin)/i,
    reason: 'gh api PUT .../pulls/N/merge con force/admin prohibido (R22 §8 / R23 §9.3).',
  },
  {
    re: /\bgit\s+push\s+[^|&;]*(--force\b|--force-with-lease\b|\s-f\b)[^|&;]*\borigin\s+main\b/i,
    reason: 'Force-push a main prohibido (R23 §9.3 restricciones duras).',
  },
  {
    re: /\bgit\s+push\s+[^|&;]*\borigin\s+main\b[^|&;]*(--force\b|--force-with-lease\b|\s-f\b)/i,
    reason: 'Force-push a main prohibido (R23 §9.3 restricciones duras).',
  },
  {
    re: /\bSKIP_PREPUSH\s*=\s*1\b[^|&;]*\b(git\s+push|gh\s+pr)/i,
    reason: 'SKIP_PREPUSH=1 inline prohibido (R22 §8 / R23 §9.3). Pre-push debe ejecutar.',
  },
  {
    re: /\bgit\s+(push|commit)\s+[^|&;]*--no-verify\b/i,
    reason: '--no-verify en git push/commit prohibido (R23 §9.3). Hooks de validación deben ejecutar.',
  },
  {
    re: /\bgit\s+commit\s+[^|&;]*--no-gpg-sign\b/i,
    reason: '--no-gpg-sign solo si el usuario lo autoriza explícitamente (R23 §9.3).',
  },
  {
    re: /\bHUSKY\s*=\s*0\b[^|&;]*\b(git\s+push|git\s+commit|gh\s+pr)/i,
    reason: 'HUSKY=0 inline prohibido (R22 §8 / R23 §9.3). Desactivar husky es bypass de hooks.',
  },
];

for (const { re, reason } of BANNED) {
  if (re.test(cmd)) {
    // Imprimir el JSON de decisión a stdout y el reason a stderr para que
    // Claude Code lo muestre al operador.
    const out = {
      decision: 'block',
      reason: `R23 Frente D hook: ${reason}\nSi hay emergencia real, escalar a release-manager humano.`,
    };
    process.stdout.write(JSON.stringify(out) + '\n');
    process.stderr.write(out.reason + '\n');
    process.exit(2);
  }
}

// No match → permitir sin ruido.
process.stdout.write(JSON.stringify({ decision: 'approve' }) + '\n');
process.exit(0);
