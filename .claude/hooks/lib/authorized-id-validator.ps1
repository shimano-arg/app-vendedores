# authorized-id-validator.ps1 - Libreria compartida del hook R11 hardening.
#
# Expone funciones puras (dot-source friendly) para:
#   - Classify-Rule         ($ruleId) -> "critical" | "non_critical"
#   - Get-OperationKind     ($toolName, $toolInput) -> string tipo "bash:git-push"
#   - Resolve-OperationScopes ($operationKind, $repoRoot) -> array<string> scopes a buscar
#   - Read-AuthorizationsRuntime ($repoRoot) -> PSCustomObject | $null
#   - Verify-AuthorizedId   ($authId, $context) -> PSCustomObject con:
#                              Allowed (bool), Reason (string), FailedCheck (string), Entry (obj|null)
#
# Diseno:
#   - 4 checks en Verify-AuthorizedId: existencia, vigencia, scope, actor.
#   - Fail-closed en los 4: cualquier fallo devuelve Allowed=$false.
#   - Metadata corrupta (JSON mal parseado) => Allowed=$false con FailedCheck="corrupted_registry".
#   - Registro ausente => Allowed=$false con FailedCheck="registry_missing" (fail-closed explicito).
#
# Convencion operation_kind:
#   - bash:git-push          git push ...
#   - bash:git-reset         git reset ...
#   - bash:git-clean         git clean ...
#   - bash:git-branch-D      git branch -D ...
#   - bash:rm-rf             rm -rf ...
#   - bash:git-merge         git merge ...
#   - bash:firebase-deploy   firebase deploy ...
#   - bash:vercel-deploy     vercel deploy / vercel ...
#   - bash:npm-publish       npm publish ...
#   - bash:gh-pr-merge       gh pr merge ...
#   - write:<relpath>        Write tool a <relpath>
#   - edit:<relpath>         Edit tool a <relpath>
#   - bash:other             comando bash/ps1 que no cae en lo anterior
#   - unknown                no se pudo clasificar
#
# El patron en scope admite wildcards '*' estilo glob (no '/'). Ej:
#   bash:git-push            matchea exacto
#   bash:git-*               matchea bash:git-push, bash:git-reset
#   write:docs/**            matchea write:docs/foo/bar.md
#   *                        matchea cualquier operation_kind
#
# Clasificacion por defecto (Classify-Rule):
#   - critical:     R-01, R-02, R-03, R-05
#   - non_critical: R-04
#   (puede ser override por entrada con "criticality": "critical"/"non_critical" en el registro)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

# --------------------------------------------------------------------------
# Classify-Rule
# --------------------------------------------------------------------------
function Classify-Rule {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$RuleId
  )
  # Criticos: tocan prod / integridad / secretos.
  $critical = @('R-01', 'R-02', 'R-03', 'R-05')
  # No criticos: ayudan a disciplina pero no a seguridad.
  $nonCritical = @('R-04')
  if ($critical -contains $RuleId) { return 'critical' }
  if ($nonCritical -contains $RuleId) { return 'non_critical' }
  # Default fail-closed: si no conocemos la regla, la tratamos como critica.
  return 'critical'
}

# --------------------------------------------------------------------------
# Get-OperationKind
# --------------------------------------------------------------------------
function Get-OperationKind {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$ToolName,
    [Parameter()]$ToolInput,
    [Parameter()][string]$RepoRoot
  )
  if ($ToolName -eq 'Bash' -or $ToolName -eq 'PowerShell') {
    $cmd = ''
    if ($ToolInput -and ($ToolInput.PSObject.Properties.Name -contains 'command')) {
      $cmd = [string]$ToolInput.command
    }
    if ([string]::IsNullOrEmpty($cmd)) { return 'bash:unknown' }
    # Patrones ordenados por especificidad.
    if ($cmd -match '(?i)\bgh\s+pr\s+merge\b')         { return 'bash:gh-pr-merge' }
    if ($cmd -match '(?i)\bfirebase\s+deploy\b')       { return 'bash:firebase-deploy' }
    if ($cmd -match '(?i)\bvercel\s+(deploy\b|$|\s)')  { return 'bash:vercel-deploy' }
    if ($cmd -match '(?i)\bnpm\s+publish\b')           { return 'bash:npm-publish' }
    if ($cmd -match '(?i)\bgit\s+push\b')              { return 'bash:git-push' }
    if ($cmd -match '(?i)\bgit\s+merge\b')             { return 'bash:git-merge' }
    if ($cmd -match '(?i)\bgit\s+reset\s+--hard\b')    { return 'bash:git-reset' }
    if ($cmd -match '(?i)\bgit\s+clean\s+-f')          { return 'bash:git-clean' }
    if ($cmd -match '(?i)\bgit\s+branch\s+-D\b')       { return 'bash:git-branch-D' }
    if ($cmd -match '(?i)\brm\s+-rf\b')                { return 'bash:rm-rf' }
    if ($cmd -match '(?i)\bRemove-Item\s+.*-Recurse')  { return 'bash:remove-item-recurse' }
    return 'bash:other'
  }
  if ($ToolName -eq 'Write' -or $ToolName -eq 'Edit') {
    $filePath = ''
    if ($ToolInput -and ($ToolInput.PSObject.Properties.Name -contains 'file_path')) {
      $filePath = [string]$ToolInput.file_path
    }
    if ([string]::IsNullOrEmpty($filePath)) { return "{0}:unknown" -f $ToolName.ToLower() }
    $rel = $filePath
    if (-not [string]::IsNullOrEmpty($RepoRoot)) {
      $repoNorm = ($RepoRoot -replace '\\', '/').TrimEnd('/')
      $absNorm  = ($filePath -replace '\\', '/')
      if ($absNorm.StartsWith($repoNorm + '/')) {
        $rel = $absNorm.Substring($repoNorm.Length + 1)
      } else {
        $rel = $absNorm
      }
    } else {
      $rel = $filePath -replace '\\', '/'
    }
    return ("{0}:{1}" -f $ToolName.ToLower(), $rel)
  }
  return 'unknown'
}

# --------------------------------------------------------------------------
# Test-ScopePattern: matchea operation_kind contra pattern de scope.
# --------------------------------------------------------------------------
function Test-ScopePattern {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$OperationKind,
    [Parameter(Mandatory)][string]$Pattern
  )
  if ([string]::IsNullOrEmpty($Pattern)) { return $false }
  if ($Pattern -eq '*') { return $true }
  if ($Pattern -eq $OperationKind) { return $true }
  # Glob -> regex: * = [^/]*, ** = .*
  $esc = [Regex]::Escape($Pattern)
  $esc = $esc -replace '\\\*\\\*', '.*'
  $esc = $esc -replace '\\\*', '[^/]*'
  $regex = '^' + $esc + '$'
  return ($OperationKind -match $regex)
}

# --------------------------------------------------------------------------
# Read-AuthorizationsRuntime
# --------------------------------------------------------------------------
function Read-AuthorizationsRuntime {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$RepoRoot
  )
  # Busca el registro runtime en orden:
  #   1. .claude/governance/authorizations-runtime.json (repo)
  #   2. $env:CLAUDE_AUTHORIZATIONS_RUNTIME (override)
  # Devuelve:
  #   - $null si no existe el archivo (missing).
  #   - PSCustomObject con campo .entries (hashtable) si esta OK.
  #   - PSCustomObject con campo .corrupted=$true si JSON invalido.
  $override = $env:CLAUDE_AUTHORIZATIONS_RUNTIME
  $path = $null
  if (-not [string]::IsNullOrEmpty($override) -and (Test-Path -LiteralPath $override)) {
    $path = $override
  } else {
    $candidate = Join-Path $RepoRoot '.claude/governance/authorizations-runtime.json'
    if (Test-Path -LiteralPath $candidate) { $path = $candidate }
  }
  if (-not $path) {
    return [pscustomobject]@{ missing = $true; corrupted = $false; entries = @{}; path = $null }
  }
  try {
    $raw = Get-Content -LiteralPath $path -Encoding UTF8 -Raw
    if ([string]::IsNullOrWhiteSpace($raw)) {
      return [pscustomobject]@{ missing = $false; corrupted = $true; entries = @{}; path = $path }
    }
    $obj = $raw | ConvertFrom-Json -ErrorAction Stop
    if (-not $obj.PSObject.Properties.Name -contains 'entries') {
      return [pscustomobject]@{ missing = $false; corrupted = $true; entries = @{}; path = $path }
    }
    # Normaliza entries a hashtable (nombre -> psobj).
    $entries = @{}
    foreach ($prop in $obj.entries.PSObject.Properties) {
      $entries[$prop.Name] = $prop.Value
    }
    return [pscustomobject]@{ missing = $false; corrupted = $false; entries = $entries; path = $path }
  } catch {
    return [pscustomobject]@{ missing = $false; corrupted = $true; entries = @{}; path = $path }
  }
}

# --------------------------------------------------------------------------
# Verify-AuthorizedId
# --------------------------------------------------------------------------
function Verify-AuthorizedId {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$AuthId,
    [Parameter(Mandatory)][hashtable]$Context
    # Context keys requeridos:
    #   RepoRoot (string)
    #   OperationKind (string)
    #   Actor (string)  -> CLAUDE_AGENT_ID o fallback session_id
    #   Now (datetime, UTC)
    #   Criticality (string, 'critical'|'non_critical') [opcional; default 'critical']
  )
  $result = [ordered]@{
    Allowed     = $false
    Reason      = ''
    FailedCheck = ''
    Entry       = $null
  }
  if ([string]::IsNullOrWhiteSpace($AuthId)) {
    $result.FailedCheck = 'missing_authid'
    $result.Reason = 'no se encontro marcador authorized:<id> en el comando ni en metadata.'
    return [pscustomobject]$result
  }
  # Formato basico del id (anti-injection y anti-ruido).
  if ($AuthId -notmatch '^[A-Za-z0-9][A-Za-z0-9._\-]{2,63}$') {
    $result.FailedCheck = 'invalid_authid_format'
    $result.Reason = ("formato invalido del id '{0}' (regex ^[A-Za-z0-9][A-Za-z0-9._\-]{{2,63}}$)." -f $AuthId)
    return [pscustomobject]$result
  }

  $registry = Read-AuthorizationsRuntime -RepoRoot $Context.RepoRoot
  if ($registry.missing) {
    $result.FailedCheck = 'registry_missing'
    $result.Reason = 'no existe el registro .claude/governance/authorizations-runtime.json.'
    return [pscustomobject]$result
  }
  if ($registry.corrupted) {
    $result.FailedCheck = 'corrupted_registry'
    $result.Reason = ("JSON invalido en registro ({0}); tratado como fail-closed." -f $registry.path)
    return [pscustomobject]$result
  }

  # Check 1: existencia.
  if (-not $registry.entries.ContainsKey($AuthId)) {
    $result.FailedCheck = 'authid_not_found'
    $result.Reason = ("authorized:<id>='{0}' no esta registrado en {1}." -f $AuthId, $registry.path)
    return [pscustomobject]$result
  }
  $entry = $registry.entries[$AuthId]
  $result.Entry = $entry

  # Check 1b: entrada SELFTEST solo permitida con bandera env explicita.
  # Esto evita que self-test entries se usen accidentalmente en runtime productivo.
  $isSelftest = $false
  if ($entry.PSObject.Properties.Name -contains 'is_selftest') {
    try { $isSelftest = [bool]$entry.is_selftest } catch { $isSelftest = $false }
  }
  if ($isSelftest) {
    $allowSelftest = $env:CLAUDE_R11_ALLOW_SELFTEST
    if ($allowSelftest -ne '1') {
      $result.FailedCheck = 'selftest_entry_in_production'
      $result.Reason = ("entry '{0}' esta marcada is_selftest=true; solo valida en tests (CLAUDE_R11_ALLOW_SELFTEST=1)." -f $AuthId)
      return [pscustomobject]$result
    }
  }

  # Normaliza campos requeridos.
  $entryCrit = ''
  if ($entry.PSObject.Properties.Name -contains 'criticality') { $entryCrit = [string]$entry.criticality }
  $entryActor = ''
  if ($entry.PSObject.Properties.Name -contains 'actor') { $entryActor = [string]$entry.actor }
  $entryValidUntil = ''
  if ($entry.PSObject.Properties.Name -contains 'valid_until') { $entryValidUntil = [string]$entry.valid_until }
  $entryScope = @()
  if ($entry.PSObject.Properties.Name -contains 'scope') {
    $entryScope = @($entry.scope)
  }

  # Check 2: vigencia.
  if ([string]::IsNullOrEmpty($entryValidUntil)) {
    $result.FailedCheck = 'missing_valid_until'
    $result.Reason = ("entry '{0}' no tiene 'valid_until'." -f $AuthId)
    return [pscustomobject]$result
  }
  $parsedValidUntil = $null
  try {
    $parsedValidUntil = [datetime]::Parse($entryValidUntil, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::RoundtripKind)
    $parsedValidUntil = $parsedValidUntil.ToUniversalTime()
  } catch {
    $result.FailedCheck = 'invalid_valid_until'
    $result.Reason = ("entry '{0}' tiene 'valid_until' invalido: {1}" -f $AuthId, $entryValidUntil)
    return [pscustomobject]$result
  }
  $now = $Context.Now
  if (-not $now) { $now = (Get-Date).ToUniversalTime() }
  if ($now -gt $parsedValidUntil) {
    $result.FailedCheck = 'expired'
    $result.Reason = ("authorized:<id>='{0}' expirado: valid_until={1}, now={2}." -f $AuthId, $parsedValidUntil.ToString('o'), $now.ToString('o'))
    return [pscustomobject]$result
  }

  # Check 3: scope.
  if (-not $entryScope -or $entryScope.Count -eq 0) {
    $result.FailedCheck = 'missing_scope'
    $result.Reason = ("entry '{0}' no tiene 'scope' definido." -f $AuthId)
    return [pscustomobject]$result
  }
  $opKind = $Context.OperationKind
  if ([string]::IsNullOrEmpty($opKind)) { $opKind = 'unknown' }
  $scopeMatch = $false
  foreach ($pat in $entryScope) {
    if (Test-ScopePattern -OperationKind $opKind -Pattern ([string]$pat)) {
      $scopeMatch = $true
      break
    }
  }
  if (-not $scopeMatch) {
    $result.FailedCheck = 'out_of_scope'
    $result.Reason = ("operacion '{0}' no coincide con scope del authorized:<id>='{1}' (scope={2})." -f $opKind, $AuthId, (($entryScope | ForEach-Object { "'" + $_ + "'" }) -join ','))
    return [pscustomobject]$result
  }

  # Check 4: actor.
  #
  # LIMITACION CONOCIDA (R7 §5 #3): el valor de $actor proviene de
  #   $env:CLAUDE_AGENT_ID -> fallback session_id del tool_input.
  # Un prompt injection sofisticado podria lograr que el agente ejecute
  #   $env:CLAUDE_AGENT_ID = 'mi-agente'
  #   git reset --hard # authorized:A-INC-...
  # y asi suplantar un actor autorizado. Mitigaciones defense-in-depth:
  #   1. session_id (seteado por Claude Code, no manipulable desde prompt)
  #      se usa como fallback cuando no hay CLAUDE_AGENT_ID.
  #   2. Si CLAUDE_AGENT_ID viene seteado PERO session_id tambien existe,
  #      se verifica que session_id tambien matchee entry.actor (double-bind).
  #   3. Mejora futura: firmar ($token, $timestamp) con HMAC fuera del proceso
  #      del agente y validar aqui; o usar PID chain (parent process).
  if ([string]::IsNullOrEmpty($entryActor)) {
    $result.FailedCheck = 'missing_actor'
    $result.Reason = ("entry '{0}' no tiene 'actor'." -f $AuthId)
    return [pscustomobject]$result
  }
  $actor = [string]$Context.Actor
  if ([string]::IsNullOrEmpty($actor)) { $actor = '<empty>' }
  $criticality = $Context.Criticality
  if ([string]::IsNullOrEmpty($criticality)) { $criticality = 'critical' }
  # wildcard actor '*' solo permitido para non_critical.
  $actorOk = $false
  if ($entryActor -eq '*') {
    if ($criticality -eq 'non_critical') { $actorOk = $true }
    else {
      $result.FailedCheck = 'wildcard_actor_in_critical'
      $result.Reason = ("actor='*' no permitido para operaciones criticas (entry '{0}')." -f $AuthId)
      return [pscustomobject]$result
    }
  } else {
    $actorOk = ($entryActor -eq $actor)
  }
  if (-not $actorOk) {
    $result.FailedCheck = 'actor_mismatch'
    $result.Reason = ("actor='{0}' no coincide con entry.actor='{1}' (entry '{2}')." -f $actor, $entryActor, $AuthId)
    return [pscustomobject]$result
  }

  # Check 4b (defense-in-depth informativo): si entry tiene campo
  # 'require_session_id_match: true' (opcional), exigimos que entry.actor
  # tambien matchee el session_id del tool call (doble canal). Esto permite
  # a los autorizadores humanos activar hardening extra para operaciones
  # donde el riesgo de spoofing via CLAUDE_AGENT_ID es relevante, sin
  # romper el flujo normal (donde entry.actor suele ser un nombre
  # mnemotecnico tipo 'mi-agente' y session_id es un UUID).
  $requireSessionMatch = $false
  if ($entry.PSObject.Properties.Name -contains 'require_session_id_match') {
    try { $requireSessionMatch = [bool]$entry.require_session_id_match } catch { $requireSessionMatch = $false }
  }
  if ($requireSessionMatch -and $entryActor -ne '*') {
    $sessionId = [string]$Context.SessionId
    if ([string]::IsNullOrEmpty($sessionId) -or $entryActor -ne $sessionId) {
      $result.FailedCheck = 'session_id_mismatch'
      $result.Reason = ("defense-in-depth: entry '{0}' exige session_id_match pero session_id='{1}' != entry.actor='{2}'. Posible spoofing via CLAUDE_AGENT_ID env var." -f $AuthId, $sessionId, $entryActor)
      return [pscustomobject]$result
    }
  }

  # Check 5 (extra): coherencia de criticidad entre regla y entry.
  # Si la regla es critical pero la entry es non_critical, fail-closed: alguien quiso
  # autorizar una operacion critica con una entry blandita.
  if ($criticality -eq 'critical' -and $entryCrit -eq 'non_critical') {
    $result.FailedCheck = 'criticality_downgrade'
    $result.Reason = ("entry '{0}' marcada como non_critical pero la regla es critical." -f $AuthId)
    return [pscustomobject]$result
  }

  # Todos los checks OK.
  $result.Allowed = $true
  $result.Reason = ('ok (expires={0}, actor={1}, scope_match=1)' -f $parsedValidUntil.ToString('o'), $actor)
  return [pscustomobject]$result
}

# --------------------------------------------------------------------------
# Extract-AuthorizedIdFromCommand
# --------------------------------------------------------------------------
function Extract-AuthorizedIdFromCommand {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$Command
  )
  # Busca "# authorized:<id>" o "authorized:<id>" (sin comentario) en el comando.
  if ([string]::IsNullOrEmpty($Command)) { return $null }
  $m = [regex]::Match($Command, '(?i)#\s*authorized:\s*([A-Za-z0-9][A-Za-z0-9._\-]{2,63})')
  if ($m.Success) { return $m.Groups[1].Value }
  $m2 = [regex]::Match($Command, '(?i)(?<![A-Za-z0-9_\-])authorized:\s*([A-Za-z0-9][A-Za-z0-9._\-]{2,63})')
  if ($m2.Success) { return $m2.Groups[1].Value }
  return $null
}

# No se exporta via Export-ModuleMember porque es dot-source-only (.ps1).
