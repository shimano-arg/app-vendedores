# pre-tool-use-gate.ps1 - F1.3 hook PreToolUse del Sistema Operativo Claude Code.
#
# Barrera preventiva fail-closed: inspecciona el tool call pendiente ANTES de ejecucion
# y devuelve permissionDecision=deny cuando dispara alguna regla. Cumple requisito
# preventivo R11 segun F1_3_R11_PREVENTIVO_REPORT.md.
#
# Reglas que deniegan (todas fail-closed, sin excepcion silenciosa):
#   R-01 secret-in-arg       Deniega si el comando/contenido lleva token, api_key,
#                            bearer, password=, aws_, firebase_ en texto plano.
#   R-02 destructive-no-auth Deniega git reset --hard, git clean -fd, rm -rf de paths
#                            sensibles (node_modules permitido explicito), git push
#                            --force fuera de rama del worktree.
#   R-03 push-sin-contrato   Deniega git push/merge/deploy cuando no hay Goal Contract
#                            activo (.claude/contracts/active/*.yml) o esta en status
#                            != autorizada/implementando/verificando.
#   R-04 fuera-de-scope      Deniega Write/Edit a path que no matchea ningun pattern de
#                            in_scope del Goal Contract activo (si hay in_scope).
#   R-05 branch-reservado    Deniega git push a rama reservada por otro agent_id segun
#                            scripts/governance/worktree_reservations.py.
#
# Diseno:
#   - Lee JSON desde stdin (schema oficial Claude Code: tool_name + tool_input + session_id + cwd).
#   - Escribe JSON a stdout con hookSpecificOutput.permissionDecision = allow/deny + reason.
#   - En caso de excepcion interna, devuelve exit 0 y permite flujo normal de permisos
#     (NO fail-closed en bugs del hook para no bloquear sesiones por errores propios).
#     El fail-closed es sobre la REGLA matcheada, no sobre la ejecucion del hook.
#   - Logging estructurado a .claude/logs/pre-tool-use-YYYY-MM-DD.jsonl con decision,
#     rule_id y session_id. Sanitiza secrets antes de persistir (reusa Redact-Sensitive).
#   - Compatible Windows PowerShell 5.1 (sin pwsh 7-only idioms).
#
# Entrada ejemplo (segun doc oficial code.claude.com/docs/en/hooks):
#   {
#     "hook_event_name": "PreToolUse",
#     "tool_name": "Bash",
#     "tool_input": { "command": "git push origin main", "description": "..." },
#     "session_id": "abc-123",
#     "cwd": "C:\\...\\APP VENDEDORES"
#   }
#
# Salida en caso de deny:
#   { "hookSpecificOutput": { "hookEventName": "PreToolUse",
#                             "permissionDecision": "deny",
#                             "permissionDecisionReason": "R-01: ..." } }
#
# Salida en caso de allow: exit 0 sin stdout (deja el flujo normal de permisos).

[CmdletBinding()]
param()

$ErrorActionPreference = 'Continue'

# --- Helpers ---

function Redact-Sensitive {
  param([string]$text)
  if ([string]::IsNullOrEmpty($text)) { return $text }
  return ($text -replace '(?i)([^\s\\/]*)(password|secret|token|apikey|api[-_]?key|credential|bearer)([^\s\\/=]*)', '[REDACTED]')
}

function Write-DenyDecision {
  param(
    [string]$RuleId,
    [string]$Reason
  )
  $decision = [ordered]@{
    hookSpecificOutput = [ordered]@{
      hookEventName             = 'PreToolUse'
      permissionDecision        = 'deny'
      permissionDecisionReason  = ("{0}: {1}" -f $RuleId, $Reason)
    }
  }
  Write-Output ($decision | ConvertTo-Json -Compress -Depth 5)
}

function Log-Decision {
  param(
    [string]$Decision,
    [string]$RuleId,
    [string]$ToolName,
    [string]$SessionId,
    [string]$Summary
  )
  try {
    $logDir = Join-Path $PSScriptRoot '..\logs'
    if (-not (Test-Path -LiteralPath $logDir)) {
      New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    }
    $date = (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd')
    $logFile = Join-Path $logDir ("pre-tool-use-" + $date + ".jsonl")
    $entry = [ordered]@{
      timestamp  = (Get-Date).ToUniversalTime().ToString('o')
      event      = 'PreToolUse'
      decision   = $Decision
      rule_id    = $RuleId
      tool       = $ToolName
      session_id = $SessionId
      summary    = (Redact-Sensitive -text $Summary)
    }
    $line = ($entry | ConvertTo-Json -Compress -Depth 5)
    Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8
  } catch {
    # Logging defensivo: nunca propaga al hook principal.
  }
}

function Get-ActiveGoalContract {
  param([string]$RepoRoot)
  # Devuelve $null si no hay contratos activos o si no se puede parsear.
  # Devuelve objeto PSCustomObject con campos minimos (task_id, status, in_scope, authorizations)
  # extraidos del primer .yml valido encontrado bajo .claude/contracts/active/.
  $activeDir = Join-Path $RepoRoot '.claude/contracts/active'
  if (-not (Test-Path -LiteralPath $activeDir)) { return $null }
  $yml = @(Get-ChildItem -LiteralPath $activeDir -Filter '*.yml' -File -ErrorAction SilentlyContinue)
  if ($yml.Count -eq 0) { return $null }
  # Parse minimo (sin dep js-yaml): regex lineas top-level clave: valor.
  # Para in_scope y authorizations, capturamos lista de items con "- ".
  $contract = [ordered]@{
    task_id        = $null
    status         = $null
    in_scope       = @()
    authorizations = @()
    file           = $yml[0].FullName
  }
  $current = $null
  foreach ($line in (Get-Content -LiteralPath $yml[0].FullName -Encoding UTF8)) {
    if ($line -match '^\s*#') { continue }
    if ($line -match '^task_id:\s*(.+)$') {
      $contract.task_id = $Matches[1].Trim()
      $current = $null
      continue
    }
    if ($line -match '^status:\s*(.+)$') {
      $contract.status = $Matches[1].Trim()
      $current = $null
      continue
    }
    if ($line -match '^in_scope:\s*$') {
      $current = 'in_scope'
      continue
    }
    if ($line -match '^authorizations:\s*$') {
      $current = 'authorizations'
      continue
    }
    if ($line -match '^[a-zA-Z_]+:') {
      $current = $null
      continue
    }
    if ($current -eq 'in_scope' -and $line -match '^\s*-\s*(.+)$') {
      $item = $Matches[1].Trim().Trim('"').Trim("'")
      $contract.in_scope += $item
    }
    if ($current -eq 'authorizations' -and $line -match '^\s*-\s*(.+)$') {
      $contract.authorizations += $Matches[1].Trim()
    }
  }
  return [pscustomobject]$contract
}

function Test-PathInScope {
  param(
    [string]$RelPath,
    [string[]]$ScopePatterns
  )
  if (-not $ScopePatterns -or $ScopePatterns.Count -eq 0) { return $true }
  # Normaliza a forward slashes para comparar portable.
  $norm = $RelPath -replace '\\', '/'
  foreach ($pat in $ScopePatterns) {
    $normPat = $pat -replace '\\', '/'
    if ($normPat -eq $norm) { return $true }
    if ($norm.StartsWith($normPat)) { return $true }
    # glob simple: tratamos '*' como wildcard no-slash.
    $regexPat = '^' + ([Regex]::Escape($normPat) -replace '\\\*\\\*', '.*' -replace '\\\*', '[^/]*') + '$'
    if ($norm -match $regexPat) { return $true }
  }
  return $false
}

function Get-ReservedBranches {
  param([string]$RepoRoot)
  # Lee scripts/governance/reservations.json si existe. Devuelve array de PSCustomObject
  # con campos branch + agent_id. Si no existe, devuelve @().
  $storePath = Join-Path $RepoRoot 'scripts/governance/reservations.json'
  if (-not (Test-Path -LiteralPath $storePath)) { return @() }
  try {
    $raw = Get-Content -LiteralPath $storePath -Encoding UTF8 -Raw
    if ([string]::IsNullOrWhiteSpace($raw)) { return @() }
    $data = $raw | ConvertFrom-Json -ErrorAction Stop
    # Formato esperado (F2.3): { "reservations": [ { "branch": "...", "agent_id": "..." }, ... ] }
    if ($data.PSObject.Properties.Name -contains 'reservations') {
      return @($data.reservations)
    }
    return @()
  } catch {
    return @()
  }
}

# --- Main ---

try {
  # Leer stdin como stream explicito UTF-8 (en vez de [Console]::In.ReadToEnd()
  # que puede usar encoding del host). Resuelve CI Windows PS 5.1 donde el default
  # era CP1252 y payloads JSON llegaban corruptos.
  $utf8NoBom = New-Object System.Text.UTF8Encoding $false
  $stdinStream = [Console]::OpenStandardInput()
  $reader = New-Object System.IO.StreamReader($stdinStream, $utf8NoBom)
  $raw = $reader.ReadToEnd()
  $reader.Close()

  if ([string]::IsNullOrWhiteSpace($raw)) {
    # Diagnostico CI: loguea stdin vacio para debug.
    Log-Decision -Decision 'skip' -RuleId 'EMPTY_STDIN' -ToolName '' -SessionId '' -Summary 'stdin vacio al arrancar el hook'
    exit 0
  }

  $evt = $raw | ConvertFrom-Json -ErrorAction Stop

  $toolName = ''
  if ($evt.PSObject.Properties.Name -contains 'tool_name') { $toolName = [string]$evt.tool_name }

  $sessionId = ''
  if ($evt.PSObject.Properties.Name -contains 'session_id') { $sessionId = [string]$evt.session_id }

  $cwd = ''
  if ($evt.PSObject.Properties.Name -contains 'cwd') { $cwd = [string]$evt.cwd }
  if ([string]::IsNullOrEmpty($cwd)) { $cwd = (Get-Location).Path }

  $toolInput = $null
  if ($evt.PSObject.Properties.Name -contains 'tool_input') { $toolInput = $evt.tool_input }

  # Extrae campos relevantes del tool_input (segun doc oficial).
  $command  = ''
  $filePath = ''
  $content  = ''
  $oldStr   = ''
  $newStr   = ''
  if ($toolInput) {
    if ($toolInput.PSObject.Properties.Name -contains 'command')    { $command  = [string]$toolInput.command }
    if ($toolInput.PSObject.Properties.Name -contains 'file_path')  { $filePath = [string]$toolInput.file_path }
    if ($toolInput.PSObject.Properties.Name -contains 'content')    { $content  = [string]$toolInput.content }
    if ($toolInput.PSObject.Properties.Name -contains 'old_string') { $oldStr   = [string]$toolInput.old_string }
    if ($toolInput.PSObject.Properties.Name -contains 'new_string') { $newStr   = [string]$toolInput.new_string }
  }

  # --- R-01: secret-in-arg ---
  # Aplica a Bash/PowerShell (command) y a Write/Edit (content + new_string).
  # Patron: valor que SIGUE a una asignacion secret-ish, o URL con credenciales.
  $secretPatterns = @(
    'ghp_[A-Za-z0-9]{20,}',
    'github_pat_[A-Za-z0-9_]{20,}',
    'sk-[A-Za-z0-9]{20,}',
    'xox[baprs]-[A-Za-z0-9-]{10,}',
    'AIza[0-9A-Za-z_\-]{20,}',
    '(?i)aws_secret_access_key\s*=\s*[A-Za-z0-9/\+=]{20,}',
    '(?i)aws_access_key_id\s*=\s*AKIA[0-9A-Z]{10,}',
    '-----BEGIN [A-Z ]*PRIVATE KEY-----',
    '(?i)(password|passwd|pwd)\s*[:=]\s*["'']?[^\s"''<>]{6,}',
    '(?i)bearer\s+[A-Za-z0-9\.\-_]{20,}',
    '(?i)api[_\-]?key\s*[:=]\s*["'']?[A-Za-z0-9\-_]{16,}'
  )
  $haystack = @($command, $content, $newStr) -join "`n"
  foreach ($p in $secretPatterns) {
    if ($haystack -match $p) {
      $reason = "secret aparente detectado en argumentos del tool (patron '{0}')." -f $p
      Write-DenyDecision -RuleId 'R-01' -Reason $reason
      Log-Decision -Decision 'deny' -RuleId 'R-01' -ToolName $toolName -SessionId $sessionId -Summary (Redact-Sensitive -text $haystack.Substring(0, [Math]::Min(200, $haystack.Length)))
      exit 0
    }
  }

  # --- R-02: destructive-no-auth ---
  # Comando destructivo sin autorizacion individual explicita (indicador: substring
  # "ALLOW_DESTRUCTIVE=1" o comentario "# authorized:<id>" en el mismo command).
  if ($toolName -eq 'Bash' -or $toolName -eq 'PowerShell') {
    $destructivePatterns = @(
      '(?i)\bgit\s+reset\s+--hard\b',
      '(?i)\bgit\s+clean\s+-f',
      '(?i)\brm\s+-rf\s+(/|~|\$HOME|C:\\)',
      '(?i)\bRemove-Item\s+.*-Recurse',
      '(?i)\bgit\s+push\s+.*--force',
      '(?i)\bgit\s+push\s+.*-f\b',
      '(?i)\bgit\s+branch\s+-D\b',
      '(?i)\bdrop\s+table\b',
      '(?i)\btruncate\s+table\b'
    )
    $authMarker = ($command -match 'ALLOW_DESTRUCTIVE=1' -or $command -match '#\s*authorized:')
    foreach ($p in $destructivePatterns) {
      if ($command -match $p -and -not $authMarker) {
        $reason = "operacion destructiva ('{0}') sin marcador explicito de autorizacion (ALLOW_DESTRUCTIVE=1 o # authorized:<id>)." -f $p
        Write-DenyDecision -RuleId 'R-02' -Reason $reason
        Log-Decision -Decision 'deny' -RuleId 'R-02' -ToolName $toolName -SessionId $sessionId -Summary $command
        exit 0
      }
    }
  }

  # --- Contexto Goal Contract (requerido para R-03, R-04) ---
  $contract = Get-ActiveGoalContract -RepoRoot $cwd

  # --- R-03: push/deploy/merge sin Goal Contract activo valido ---
  if ($toolName -eq 'Bash' -or $toolName -eq 'PowerShell') {
    $mutatingPatterns = @(
      '(?i)\bgit\s+push\b',
      '(?i)\bgit\s+merge\b',
      '(?i)\bfirebase\s+deploy\b',
      '(?i)\bvercel\s+deploy\b',
      '(?i)\bnpm\s+publish\b',
      '(?i)\bgh\s+pr\s+merge\b'
    )
    $isMutating = $false
    foreach ($p in $mutatingPatterns) {
      if ($command -match $p) { $isMutating = $true; break }
    }
    if ($isMutating) {
      $validStatuses = @('autorizada', 'implementando', 'verificando')
      if (-not $contract) {
        Write-DenyDecision -RuleId 'R-03' -Reason 'operacion mutante sin Goal Contract activo en .claude/contracts/active/.'
        Log-Decision -Decision 'deny' -RuleId 'R-03' -ToolName $toolName -SessionId $sessionId -Summary $command
        exit 0
      }
      if (-not ($validStatuses -contains $contract.status)) {
        $reason = "Goal Contract activo esta en status='{0}'; requiere autorizada|implementando|verificando." -f $contract.status
        Write-DenyDecision -RuleId 'R-03' -Reason $reason
        Log-Decision -Decision 'deny' -RuleId 'R-03' -ToolName $toolName -SessionId $sessionId -Summary ("{0} | contract={1}" -f $command, $contract.task_id)
        exit 0
      }
    }
  }

  # --- R-04: fuera de scope de Goal Contract activo ---
  if (($toolName -eq 'Write' -or $toolName -eq 'Edit') -and $contract -and $contract.in_scope.Count -gt 0 -and -not [string]::IsNullOrEmpty($filePath)) {
    $abs = $filePath
    $relCandidate = $abs
    # Normalize cwd + abs.
    $repoNorm = ($cwd -replace '\\', '/').TrimEnd('/')
    $absNorm  = ($abs -replace '\\', '/')
    if ($absNorm.StartsWith($repoNorm + '/')) {
      $relCandidate = $absNorm.Substring($repoNorm.Length + 1)
    } else {
      $relCandidate = $absNorm
    }
    $inScope = Test-PathInScope -RelPath $relCandidate -ScopePatterns $contract.in_scope
    if (-not $inScope) {
      $reason = "path '{0}' fuera del in_scope del Goal Contract activo (task_id={1})." -f $relCandidate, $contract.task_id
      Write-DenyDecision -RuleId 'R-04' -Reason $reason
      Log-Decision -Decision 'deny' -RuleId 'R-04' -ToolName $toolName -SessionId $sessionId -Summary $relCandidate
      exit 0
    }
  }

  # --- R-05: branch reservado por otro agente ---
  if ($toolName -eq 'Bash' -or $toolName -eq 'PowerShell') {
    if ($command -match '(?i)\bgit\s+push\b') {
      $reservations = Get-ReservedBranches -RepoRoot $cwd
      if (@($reservations).Count -gt 0) {
        $ownAgent = $env:CLAUDE_AGENT_ID
        if ([string]::IsNullOrEmpty($ownAgent)) { $ownAgent = $sessionId }
        # Deteccion de branch destino en el comando (best effort).
        # Patrones aceptados:
        #   git push <remote> <branch>
        #   git push <remote> <branch>:<refspec>
        #   git push --set-upstream <remote> <branch>
        #   git push -u <remote> <branch>
        $targetBranch = $null
        $m1 = [regex]::Match($command, '(?i)^\s*git\s+push(?:\s+(?:-[uUf]|--\S+))*\s+(\S+)\s+(\S+?)(?::\S+)?\s*$')
        if ($m1.Success) {
          $targetBranch = $m1.Groups[2].Value
        }
        if ($targetBranch) {
          foreach ($r in $reservations) {
            if ($r.branch -eq $targetBranch -and $r.agent_id -ne $ownAgent) {
              $reason = "branch '{0}' reservado por agent_id='{1}' (yo='{2}'). Liberar reserva o coordinar antes de push." -f $targetBranch, $r.agent_id, $ownAgent
              Write-DenyDecision -RuleId 'R-05' -Reason $reason
              Log-Decision -Decision 'deny' -RuleId 'R-05' -ToolName $toolName -SessionId $sessionId -Summary $command
              exit 0
            }
          }
        }
      }
    }
  }

  # --- Allow ---
  Log-Decision -Decision 'allow' -RuleId '' -ToolName $toolName -SessionId $sessionId -Summary ''
  exit 0
}
catch {
  # Bug interno del hook: NO fail-closed para no bloquear sesiones por error nuestro.
  # El fail-closed aplica a las REGLAS que matchean, no a la ejecucion del script.
  try {
    Log-Decision -Decision 'error' -RuleId 'HOOK_BUG' -ToolName '' -SessionId '' -Summary ("$($_.Exception.Message)")
  } catch {}
  exit 0
}
