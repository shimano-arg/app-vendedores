# check-worktree-reservation.ps1 - PowerShell bridge for worktree reservation API.
#
# Puente de integracion entre el hook PreToolUse (PowerShell, ver PR #1503
# .claude/hooks/pre-tool-use-gate.ps1 - hoy gitignored, pendiente PR #1505
# para habilitar versionado de .claude/hooks/) y el API Python de reservas
# (scripts/governance/worktree_reservations.py + wt_lock.py).
#
# Este wrapper vive en scripts/governance/ porque .claude/ esta gitignored.
# El hook descubre el path via repo root absoluto.
#
# Diseno (R8 §12, 2026-11-30):
#   - El hook recibe JSON del tool call (tool_name + tool_input).
#   - Si el tool_name es Bash/PowerShell y el command parece un
#     `git worktree add`, invocamos este script.
#   - Este script delega el parsing + check al CLI Python (`wt_lock.py
#     check-command`) porque tiene la logica de parsing probada
#     (scripts/governance/wt_lock.py _parse_worktree_add).
#   - Devuelve exit 0 (allow) o exit 2 (deny) para que el hook PowerShell
#     lo propage al JSON de respuesta de Claude Code.
#
# Parametros:
#   -Command <string>   El comando shell completo tal como llega al hook.
#   -AgentId <string>   Opcional. Si matchea el agent_id de una reservation
#                       existente, permite (own-agent allowance).
#   -StorePath <string> Opcional. Override del default registry path.
#
# Exit codes:
#   0  Permitir (no es git worktree add, o path libre, o es propio agente).
#   2  Denegar (git worktree add sobre path reservado por otro agente).
#   10 Error interno (python no encontrado, CLI roto, etc.). El hook deberia
#      tratar esto como "no decidir" y permitir (fail-open ante bugs propios,
#      consistente con la politica del hook principal).
#
# Uso desde el hook:
#   $rc = & (Join-Path $PSScriptRoot 'check-worktree-reservation.ps1') `
#     -Command $command `
#     -AgentId $env:CLAUDE_AGENT_ID
#   if ($rc -eq 2) {
#     Write-DenyDecision -RuleId 'R-05' -Reason '...' ; exit 0
#   }
#
# NOTA: este script NO modifica el store. Solo consulta. Para reservar/liberar,
# el orquestador o agent debe invocar `wt_lock.py reserve/release` directamente.

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$Command,

  [string]$AgentId,

  [string]$StorePath
)

$ErrorActionPreference = 'Stop'

# This script lives at scripts/governance/, so wt_lock.py is a sibling.
$cliPath = Join-Path $PSScriptRoot 'wt_lock.py'

if (-not (Test-Path -LiteralPath $cliPath)) {
  # Bridge CLI missing -> treat as internal error, fail-open.
  Write-Output ("{{""ok"":false,""error"":""CLI_NOT_FOUND"",""path"":""{0}""}}" -f $cliPath)
  exit 10
}

# Discover python exe. Prefer `python` on PATH (both Windows and Unix).
$pythonExe = Get-Command python -ErrorAction SilentlyContinue
if (-not $pythonExe) {
  $pythonExe = Get-Command python3 -ErrorAction SilentlyContinue
}
if (-not $pythonExe) {
  Write-Output '{"ok":false,"error":"PYTHON_NOT_FOUND"}'
  exit 10
}

# Build CLI args. check-command devuelve 0/2/10 en los mismos exit codes
# que queremos propagar.
$cliArgs = @()
if ($StorePath) {
  $cliArgs += @('--store', $StorePath)
}
$cliArgs += @('check-command', '--command', $Command)
if ($AgentId) {
  $cliArgs += @('--agent-id', $AgentId)
}

try {
  # Capture stdout + stderr. Use direct call operator instead of
  # Start-Process so we get the exit code and stdout naturally.
  $stdout = & $pythonExe.Source $cliPath @cliArgs 2>$null
  $rc = $LASTEXITCODE
} catch {
  Write-Output ("{{""ok"":false,""error"":""CLI_CRASH"",""message"":""{0}""}}" -f $_.Exception.Message)
  exit 10
}

# Forward the CLI's JSON output (useful for the hook to log/print).
if ($stdout) {
  Write-Output $stdout
}

# Normalize exit codes:
#   wt_lock.py check-command returns 0 (safe), 2 (conflict), or others.
#   We pass them through. The hook will interpret 0=allow, 2=deny.
if ($rc -eq 0 -or $rc -eq 2) {
  exit $rc
}
# Any other code (1=internal, 4=schema_mismatch, 10=no-match) -> fail-open.
# A valid check-command NEVER returns 10 because it handles non-worktree-add
# commands as "action: not_worktree_add" with exit 0. If we see 10 here, the
# CLI changed semantics.
Write-Output ("{{""ok"":false,""error"":""UNEXPECTED_RC"",""rc"":{0}}}" -f $rc)
exit 10
