# post-tool-use-log.ps1 — F1.3 hook PostToolUse del Sistema Operativo Claude Code.
#
# Lee JSON del stdin con metadata del tool call + resultado y appendea una linea
# sanitizada en .claude/logs/tool-use-YYYY-MM-DD.jsonl. NUNCA bloquea la operacion;
# cualquier error se tragua y se devuelve exit 0.
#
# Sanitizacion:
#   - Redacta tokens/secrets/passwords/keys en el campo "path" y en strings generales.
#   - Nunca persiste stdout/stderr del tool (solo exit_code y duracion).
#   - Nunca copia datos personales del usuario.
#
# Diseno F1.3 §2: logging defensivo + rollup manual semanal (gitignored).

[CmdletBinding()]
param()

$ErrorActionPreference = 'SilentlyContinue'

try {
  $raw = [Console]::In.ReadToEnd()
  if ([string]::IsNullOrWhiteSpace($raw)) {
    exit 0
  }

  $evt = $raw | ConvertFrom-Json -ErrorAction Stop

  function Redact-Sensitive {
    param([string]$text)
    if ([string]::IsNullOrEmpty($text)) { return $text }
    # Redacta nombres de archivos/segmentos que contengan palabras clave sensibles.
    return ($text -replace '(?i)([^\s\\/]*)(password|secret|token|apikey|api[-_]?key|credential)([^\s\\/]*)', '[REDACTED]')
  }

  $pathSan = $null
  if ($evt.PSObject.Properties.Name -contains 'path') {
    $pathSan = Redact-Sensitive -text ([string]$evt.path)
  }

  $toolName = $null
  if ($evt.PSObject.Properties.Name -contains 'tool') { $toolName = [string]$evt.tool }

  $sessionId = $null
  if ($evt.PSObject.Properties.Name -contains 'session_id') { $sessionId = [string]$evt.session_id }

  $exitCode = $null
  if ($evt.PSObject.Properties.Name -contains 'exit_code') { $exitCode = $evt.exit_code }

  $durationMs = $null
  if ($evt.PSObject.Properties.Name -contains 'duration_ms') { $durationMs = $evt.duration_ms }

  $allowed = $null
  if ($evt.PSObject.Properties.Name -contains 'allowed') { $allowed = $evt.allowed }

  $sanitized = [ordered]@{
    timestamp   = (Get-Date).ToUniversalTime().ToString('o')
    tool        = $toolName
    session_id  = $sessionId
    exit_code   = $exitCode
    duration_ms = $durationMs
    allowed     = $allowed
    path        = $pathSan
  }

  $logDir = Join-Path $PSScriptRoot '..\logs'
  if (-not (Test-Path -LiteralPath $logDir)) {
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
  }

  $date = (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd')
  $logFile = Join-Path $logDir ("tool-use-" + $date + ".jsonl")

  $line = ($sanitized | ConvertTo-Json -Compress -Depth 5)
  # Append atomico: una linea por evento.
  Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8
}
catch {
  # No propagamos errores — es logging defensivo y nunca debe bloquear.
}

exit 0
