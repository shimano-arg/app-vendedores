# pretool-r11-hardening.ps1 - Hook PreToolUse R11 hardening.
#
# Complementa pre-tool-use-gate.ps1 (PR #1503) aplicando:
#   (a) Clasificacion CRITICAL vs NON_CRITICAL por regla; fail-closed estricto solo para
#       criticas. Las no-criticas devuelven allow con warning en log (no bloquean).
#   (b) Validacion de 'authorized:<id>' contra registro protegido
#       .claude/governance/authorizations-runtime.json con 4 checks:
#         1. Existencia  (id registrado).
#         2. Vigencia    (valid_until > now UTC).
#         3. Scope       (operation_kind matchea algun pattern de entry.scope).
#         4. Actor       (CLAUDE_AGENT_ID o session_id matchea entry.actor; '*' solo non_critical).
#       + Check 5 (defense-in-depth): si la regla es critical pero entry es non_critical,
#       fail-closed por criticality_downgrade.
#
# Entrada (stdin JSON):
#   { "hook_event_name": "PreToolUse",
#     "tool_name": "Bash",
#     "tool_input": { "command": "git reset --hard origin/main # authorized:A-INC-2026-11-30-01" },
#     "session_id": "abc-123", "cwd": "..." }
#
# Salida (stdout JSON si deny; silencio + exit 0 si allow):
#   { "hookSpecificOutput": { "hookEventName": "PreToolUse",
#                             "permissionDecision": "deny",
#                             "permissionDecisionReason": "R-02-HARDEN: ..." } }
#
# Convenciones:
#   - Rule IDs del hardening tienen sufijo -HARDEN para distinguir del hook #1503.
#   - Fail-closed: bugs internos del hook -> exit 0 (NO bloquea sesion por error propio);
#     pero la REGLA matcheada siempre deniega si falla.
#   - Logs en .claude/logs/pretool-r11-hardening-YYYY-MM-DD.jsonl.

[CmdletBinding()]
param()

$ErrorActionPreference = 'Continue'

# Dot-source validator library.
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
$libPath = Join-Path $scriptDir 'lib/authorized-id-validator.ps1'
if (-not (Test-Path -LiteralPath $libPath)) {
  # Si falta la lib, fail-open con log (no podemos validar).
  try {
    $logDir = Join-Path $scriptDir '..\logs'
    if (-not (Test-Path -LiteralPath $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
    $date = (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd')
    $logFile = Join-Path $logDir ("pretool-r11-hardening-" + $date + ".jsonl")
    $msg = @{ timestamp = (Get-Date).ToUniversalTime().ToString('o'); event='PreToolUse'; decision='error'; rule_id='LIB_MISSING'; summary="validator library ausente en $libPath" } | ConvertTo-Json -Compress
    Add-Content -LiteralPath $logFile -Value $msg -Encoding UTF8
  } catch {}
  exit 0
}
. $libPath

# --- Helpers ---

function Write-DenyDecision {
  param([string]$RuleId, [string]$Reason)
  $decision = [ordered]@{
    hookSpecificOutput = [ordered]@{
      hookEventName             = 'PreToolUse'
      permissionDecision        = 'deny'
      permissionDecisionReason  = ("{0}: {1}" -f $RuleId, $Reason)
    }
  }
  Write-Output ($decision | ConvertTo-Json -Compress -Depth 5)
}

function Redact-Sensitive {
  param([string]$text)
  if ([string]::IsNullOrEmpty($text)) { return $text }
  # Redacta valores literales de patrones conocidos (tokens, bearer, api_key=valor).
  $t = $text
  $t = $t -replace '(?i)(ghp_[A-Za-z0-9]{20,})', '[REDACTED_GHP]'
  $t = $t -replace '(?i)(github_pat_[A-Za-z0-9_]{20,})', '[REDACTED_PAT]'
  $t = $t -replace '(?i)(sk-[A-Za-z0-9]{20,})', '[REDACTED_SK]'
  $t = $t -replace '(?i)(xox[baprs]-[A-Za-z0-9-]{10,})', '[REDACTED_SLACK]'
  $t = $t -replace '(?i)(AIza[0-9A-Za-z_\-]{20,})', '[REDACTED_GOOGLE]'
  $t = $t -replace '(?i)(bearer\s+)([A-Za-z0-9\.\-_]{20,})', '$1[REDACTED]'
  $t = $t -replace '(?i)(password|passwd|pwd|api[_\-]?key)(\s*[:=]\s*["'']?)([^\s"''<>]{6,})', '$1$2[REDACTED]'
  return $t
}

function Log-Decision {
  param(
    [string]$Decision,
    [string]$RuleId,
    [string]$Criticality,
    [string]$ToolName,
    [string]$SessionId,
    [string]$AuthId,
    [string]$FailedCheck,
    [string]$OperationKind,
    [string]$Actor,
    [string]$Summary
  )
  try {
    $logDir = Join-Path $scriptDir '..\logs'
    if (-not (Test-Path -LiteralPath $logDir)) {
      New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    }
    $date = (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd')
    $logFile = Join-Path $logDir ("pretool-r11-hardening-" + $date + ".jsonl")
    $entry = [ordered]@{
      timestamp      = (Get-Date).ToUniversalTime().ToString('o')
      event          = 'PreToolUse'
      decision       = $Decision
      rule_id        = $RuleId
      criticality    = $Criticality
      tool           = $ToolName
      session_id     = $SessionId
      authorized_id  = $AuthId
      failed_check   = $FailedCheck
      operation_kind = $OperationKind
      actor          = $Actor
      summary        = (Redact-Sensitive -text $Summary)
    }
    $line = ($entry | ConvertTo-Json -Compress -Depth 5)
    Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8
  } catch {
    # logging defensivo
  }
}

# --- Main ---

try {
  $utf8NoBom = New-Object System.Text.UTF8Encoding $false
  $stdinStream = [Console]::OpenStandardInput()
  $reader = New-Object System.IO.StreamReader($stdinStream, $utf8NoBom)
  $raw = $reader.ReadToEnd()
  $reader.Close()

  if ([string]::IsNullOrWhiteSpace($raw)) {
    Log-Decision -Decision 'skip' -RuleId 'EMPTY_STDIN' -ToolName '' -SessionId '' -Summary 'stdin vacio'
    exit 0
  }

  $evt = $null
  try {
    $evt = $raw | ConvertFrom-Json -ErrorAction Stop
  } catch {
    # Metadata del tool call corrupta -> fail-closed (block).
    Write-DenyDecision -RuleId 'R-META-HARDEN' -Reason ('metadata del tool call corrupta (JSON invalido): ' + $_.Exception.Message)
    Log-Decision -Decision 'deny' -RuleId 'R-META-HARDEN' -Criticality 'critical' -ToolName '' -SessionId '' -Summary ('raw.len=' + $raw.Length)
    exit 0
  }

  $toolName = ''
  if ($evt.PSObject.Properties.Name -contains 'tool_name') { $toolName = [string]$evt.tool_name }

  $sessionId = ''
  if ($evt.PSObject.Properties.Name -contains 'session_id') { $sessionId = [string]$evt.session_id }

  $cwd = ''
  if ($evt.PSObject.Properties.Name -contains 'cwd') { $cwd = [string]$evt.cwd }
  if ([string]::IsNullOrEmpty($cwd)) { $cwd = (Get-Location).Path }

  $toolInput = $null
  if ($evt.PSObject.Properties.Name -contains 'tool_input') { $toolInput = $evt.tool_input }

  $command = ''
  if ($toolInput -and ($toolInput.PSObject.Properties.Name -contains 'command')) {
    $command = [string]$toolInput.command
  }

  # Deriva operation_kind.
  $opKind = Get-OperationKind -ToolName $toolName -ToolInput $toolInput -RepoRoot $cwd

  # Guard registro: Write/Edit sobre el propio registro de autorizaciones
  # o sobre el hook/validator/schema SIEMPRE requiere authorized:<id> CRITICAL.
  # Esto previene que el agente edite el registro durante runtime (task R7 §5 #1).
  $protectedRelPaths = @(
    '.claude/governance/authorizations-runtime.json',
    '.claude/hooks/pretool-r11-hardening.ps1',
    '.claude/hooks/lib/authorized-id-validator.ps1',
    '.claude/schemas/authorization-runtime.schema.json'
  )
  $isProtectedWrite = $false
  if ($toolName -eq 'Write' -or $toolName -eq 'Edit') {
    $relForGuard = ''
    if ($opKind -match '^(write|edit):(.+)$') { $relForGuard = $Matches[2] }
    foreach ($pp in $protectedRelPaths) {
      if ($relForGuard -eq $pp) { $isProtectedWrite = $true; break }
    }
  }

  # Actor: CLAUDE_AGENT_ID > session_id.
  $actor = $env:CLAUDE_AGENT_ID
  if ([string]::IsNullOrEmpty($actor)) { $actor = $sessionId }

  # Clasifica la regla sobre la que podriamos actuar.
  # Mapeo operation_kind -> rule_id tentativa (para clasificacion por default).
  $ruleCandidate = switch -Regex ($opKind) {
    '^bash:git-push$'           { 'R-03' }
    '^bash:git-merge$'          { 'R-03' }
    '^bash:firebase-deploy$'    { 'R-03' }
    '^bash:vercel-deploy$'      { 'R-03' }
    '^bash:npm-publish$'        { 'R-03' }
    '^bash:gh-pr-merge$'        { 'R-03' }
    '^bash:git-reset$'          { 'R-02' }
    '^bash:git-clean$'          { 'R-02' }
    '^bash:git-branch-D$'       { 'R-02' }
    '^bash:rm-rf$'              { 'R-02' }
    '^bash:remove-item-recurse$'{ 'R-02' }
    '^write:'                   { 'R-04' }
    '^edit:'                    { 'R-04' }
    default                     { '' }
  }

  $criticality = 'critical'
  if (-not [string]::IsNullOrEmpty($ruleCandidate)) {
    $criticality = Classify-Rule -RuleId $ruleCandidate
  }

  # Extraer authorized:<id> del comando (o del content de Write).
  $authId = $null
  if (-not [string]::IsNullOrEmpty($command)) {
    $authId = Extract-AuthorizedIdFromCommand -Command $command
  }
  if (-not $authId -and $toolInput) {
    $content = ''
    if ($toolInput.PSObject.Properties.Name -contains 'content') { $content = [string]$toolInput.content }
    if (-not [string]::IsNullOrEmpty($content)) {
      $authId = Extract-AuthorizedIdFromCommand -Command $content
    }
  }

  # Determinar si la operacion es sensible (requiere authorized:id).
  $requiresAuth = $false
  switch -Regex ($opKind) {
    '^bash:(git-reset|git-clean|git-branch-D|rm-rf|remove-item-recurse)$' { $requiresAuth = $true; break }
    '^bash:(git-push|git-merge|firebase-deploy|vercel-deploy|npm-publish|gh-pr-merge)$' { $requiresAuth = $true; break }
    default { }
  }
  # Protected paths: Write/Edit sobre registro/hook/validator/schema son criticos.
  if ($isProtectedWrite) {
    $requiresAuth = $true
    $criticality = 'critical'
  }
  # Write/Edit: no requiere authorized:id siempre. Solo si viene con marcador se valida.
  $hasAuth = -not [string]::IsNullOrEmpty($authId)

  if ($requiresAuth -or $hasAuth) {
    $ctx = @{
      RepoRoot      = $cwd
      OperationKind = $opKind
      Actor         = $actor
      EnvActor      = $env:CLAUDE_AGENT_ID
      SessionId     = $sessionId
      Now           = (Get-Date).ToUniversalTime()
      Criticality   = $criticality
    }
    if (-not $hasAuth) {
      # Operacion sensible sin authorized:id.
      $ruleId = 'R-AUTH-HARDEN'
      if ($criticality -eq 'critical') {
        Write-DenyDecision -RuleId $ruleId -Reason ("operacion '{0}' requiere marcador '# authorized:<id>' valido; ninguno provisto." -f $opKind)
        Log-Decision -Decision 'deny' -RuleId $ruleId -Criticality $criticality -ToolName $toolName -SessionId $sessionId -AuthId '' -FailedCheck 'missing_authid' -OperationKind $opKind -Actor $actor -Summary $command
        exit 0
      } else {
        # non_critical: warn-only (allow + log warning).
        Log-Decision -Decision 'warn' -RuleId $ruleId -Criticality $criticality -ToolName $toolName -SessionId $sessionId -AuthId '' -FailedCheck 'missing_authid' -OperationKind $opKind -Actor $actor -Summary $command
        exit 0
      }
    }

    # Hay authorized:id -> validar contra registro.
    $verify = Verify-AuthorizedId -AuthId $authId -Context $ctx
    if (-not $verify.Allowed) {
      $ruleId = 'R-AUTH-HARDEN'
      if ($criticality -eq 'critical') {
        Write-DenyDecision -RuleId $ruleId -Reason ("authorized:<id>='{0}' invalido ({1}): {2}" -f $authId, $verify.FailedCheck, $verify.Reason)
        Log-Decision -Decision 'deny' -RuleId $ruleId -Criticality $criticality -ToolName $toolName -SessionId $sessionId -AuthId $authId -FailedCheck $verify.FailedCheck -OperationKind $opKind -Actor $actor -Summary $command
        exit 0
      } else {
        # non_critical con authid invalido -> warn, no bloquea.
        Log-Decision -Decision 'warn' -RuleId $ruleId -Criticality $criticality -ToolName $toolName -SessionId $sessionId -AuthId $authId -FailedCheck $verify.FailedCheck -OperationKind $opKind -Actor $actor -Summary $command
        exit 0
      }
    }
    # authid valido.
    Log-Decision -Decision 'allow' -RuleId '' -Criticality $criticality -ToolName $toolName -SessionId $sessionId -AuthId $authId -FailedCheck '' -OperationKind $opKind -Actor $actor -Summary ('ok (expires=' + ($verify.Entry.valid_until) + ')')
    exit 0
  }

  # No sensible y sin authid: allow silencioso.
  Log-Decision -Decision 'allow' -RuleId '' -Criticality 'non_critical' -ToolName $toolName -SessionId $sessionId -AuthId '' -FailedCheck '' -OperationKind $opKind -Actor $actor -Summary ''
  exit 0
}
catch {
  # Bug interno del hook -> fail-open para no bloquear sesion; se registra para auditoria.
  try {
    Log-Decision -Decision 'error' -RuleId 'HOOK_BUG' -Criticality 'critical' -ToolName '' -SessionId '' -AuthId '' -FailedCheck 'exception' -OperationKind '' -Actor '' -Summary ("$($_.Exception.Message)")
  } catch {}
  exit 0
}
