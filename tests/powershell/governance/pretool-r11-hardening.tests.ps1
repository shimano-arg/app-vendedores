# pretool-r11-hardening.tests.ps1 - Pruebas del hook R11 hardening.
#
# Ejecucion:
#   powershell -NoProfile -ExecutionPolicy Bypass -File tests/powershell/governance/pretool-r11-hardening.tests.ps1
#
# Cobertura:
#   Positivos (4):
#     T01 + git-reset con authorized:<id> valido, actor, scope, vigencia OK -> allow
#     T02 + git push con authorized:<id> OK -> allow
#     T03 + Write con authorized:<id> non_critical wildcard actor -> allow
#     T07 + Bash read-only (ls) sin authid -> allow silencioso
#   Negativos (7 + 2 edge):
#     T04 - git reset sin authorized:<id> -> deny (missing_authid)
#     T05 - git reset con authorized:<id> inexistente -> deny (authid_not_found)
#     T06 - git reset con authorized:<id> expirado -> deny (expired)
#     T08 - git reset con authorized:<id> fuera de scope -> deny (out_of_scope)
#     T09 - git reset con authorized:<id> cuyo actor es otro -> deny (actor_mismatch)
#     T10 - metadata del tool call corrupta -> deny (R-META-HARDEN)
#     T11 - edge: registro ausente (override env apunta a path no existente) -> deny (registry_missing)
#     T12 - criticality_downgrade real (entry non_critical + scope match critical) -> deny
#     T13 - is_selftest=true usado en runtime productivo (sin CLAUDE_R11_ALLOW_SELFTEST)
#            -> deny (selftest_entry_in_production)
#     T14 - Write sobre registro authorizations-runtime.json SIN authorized:<id>
#            -> deny (protected path + missing_authid)
#
# Pattern: archivo temporal UTF-8 sin BOM + cmd.exe /c para evitar handle-lifecycle issues
#          de .NET StandardInput en PS 5.1.

[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$script:Failures = @()
$script:Count = 0

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
$repoRoot  = (Resolve-Path (Join-Path $scriptDir '..\..\..')).Path
$hookPath  = Join-Path $repoRoot '.claude\hooks\pretool-r11-hardening.ps1'
$registryPath = Join-Path $repoRoot '.claude\governance\authorizations-runtime.json'

function Invoke-Hook {
  param([Parameter(Mandatory)][hashtable]$Payload)
  $json = ($Payload | ConvertTo-Json -Compress -Depth 10)
  $utf8NoBom = New-Object System.Text.UTF8Encoding $false
  $tmpIn  = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), "r11h-in-$([guid]::NewGuid().ToString('N')).json")
  $tmpOut = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), "r11h-out-$([guid]::NewGuid().ToString('N')).txt")
  $tmpErr = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), "r11h-err-$([guid]::NewGuid().ToString('N')).txt")
  try {
    [System.IO.File]::WriteAllBytes($tmpIn, $utf8NoBom.GetBytes($json))
    $cmdLine = 'type "{0}" | powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{1}" > "{2}" 2> "{3}"' -f $tmpIn, $hookPath, $tmpOut, $tmpErr
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = 'cmd.exe'
    $psi.Arguments = '/c ' + $cmdLine
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $proc = [System.Diagnostics.Process]::Start($psi)
    $proc.WaitForExit()
    $stdout = ''
    $stderr = ''
    if (Test-Path -LiteralPath $tmpOut) { $stdout = (Get-Content -LiteralPath $tmpOut -Raw -Encoding UTF8) }
    if (Test-Path -LiteralPath $tmpErr) { $stderr = (Get-Content -LiteralPath $tmpErr -Raw -Encoding UTF8) }
    [pscustomobject]@{
      ExitCode = $proc.ExitCode
      Stdout   = if ($stdout) { $stdout.Trim() } else { '' }
      Stderr   = if ($stderr) { $stderr.Trim() } else { '' }
    }
  } finally {
    Remove-Item -LiteralPath $tmpIn, $tmpOut, $tmpErr -Force -ErrorAction SilentlyContinue
  }
}

function Invoke-HookRaw {
  # Variante que permite enviar un cuerpo raw (no JSON valido) para probar metadata corrupta.
  param([Parameter(Mandatory)][string]$RawBody)
  $utf8NoBom = New-Object System.Text.UTF8Encoding $false
  $tmpIn  = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), "r11h-rawin-$([guid]::NewGuid().ToString('N')).txt")
  $tmpOut = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), "r11h-rawout-$([guid]::NewGuid().ToString('N')).txt")
  $tmpErr = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), "r11h-rawerr-$([guid]::NewGuid().ToString('N')).txt")
  try {
    [System.IO.File]::WriteAllBytes($tmpIn, $utf8NoBom.GetBytes($RawBody))
    $cmdLine = 'type "{0}" | powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{1}" > "{2}" 2> "{3}"' -f $tmpIn, $hookPath, $tmpOut, $tmpErr
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = 'cmd.exe'
    $psi.Arguments = '/c ' + $cmdLine
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $proc = [System.Diagnostics.Process]::Start($psi)
    $proc.WaitForExit()
    $stdout = ''
    $stderr = ''
    if (Test-Path -LiteralPath $tmpOut) { $stdout = (Get-Content -LiteralPath $tmpOut -Raw -Encoding UTF8) }
    if (Test-Path -LiteralPath $tmpErr) { $stderr = (Get-Content -LiteralPath $tmpErr -Raw -Encoding UTF8) }
    [pscustomobject]@{
      ExitCode = $proc.ExitCode
      Stdout   = if ($stdout) { $stdout.Trim() } else { '' }
      Stderr   = if ($stderr) { $stderr.Trim() } else { '' }
    }
  } finally {
    Remove-Item -LiteralPath $tmpIn, $tmpOut, $tmpErr -Force -ErrorAction SilentlyContinue
  }
}

function Assert-Deny {
  param([string]$Name, [pscustomobject]$Result, [string]$ExpectedRuleId, [string]$ExpectedFailedCheckSubstr)
  $script:Count++
  $failed = $false
  $details = @()
  if ($Result.ExitCode -ne 0) { $failed = $true; $details += "exit code $($Result.ExitCode) != 0" }
  if ([string]::IsNullOrWhiteSpace($Result.Stdout)) {
    $failed = $true
    $details += "stdout vacio (esperaba JSON deny)"
    if (-not [string]::IsNullOrWhiteSpace($Result.Stderr)) {
      $details += ("stderr: " + $Result.Stderr.Substring(0, [Math]::Min(300, $Result.Stderr.Length)))
    }
  } else {
    try {
      $parsed = $Result.Stdout | ConvertFrom-Json -ErrorAction Stop
      $pd = $parsed.hookSpecificOutput.permissionDecision
      $reason = $parsed.hookSpecificOutput.permissionDecisionReason
      if ($pd -ne 'deny') { $failed = $true; $details += "permissionDecision='$pd' != deny" }
      if ($reason -notmatch "^$ExpectedRuleId\b") { $failed = $true; $details += "reason='$reason' no empieza con $ExpectedRuleId" }
      if ($ExpectedFailedCheckSubstr -and ($reason -notmatch [regex]::Escape($ExpectedFailedCheckSubstr))) {
        $failed = $true
        $details += "reason='$reason' no contiene '$ExpectedFailedCheckSubstr'"
      }
    } catch {
      $failed = $true
      $details += "JSON invalido en stdout: $($Result.Stdout)"
    }
  }
  if ($failed) {
    $script:Failures += "${Name}: " + ($details -join ' | ')
    Write-Output "### TEST [$($script:Count)] ${Name} : FAIL"
    foreach ($d in $details) { Write-Output "  - $d" }
  } else {
    Write-Output "### TEST [$($script:Count)] ${Name} : PASS"
  }
}

function Assert-Allow {
  param([string]$Name, [pscustomobject]$Result)
  $script:Count++
  $failed = $false
  $details = @()
  if ($Result.ExitCode -ne 0) { $failed = $true; $details += "exit code $($Result.ExitCode) != 0" }
  if (-not [string]::IsNullOrWhiteSpace($Result.Stdout)) {
    try {
      $parsed = $Result.Stdout | ConvertFrom-Json -ErrorAction Stop
      $pd = $parsed.hookSpecificOutput.permissionDecision
      if ($pd -eq 'deny') {
        $failed = $true
        $details += "esperaba allow pero hook devolvio deny: $($parsed.hookSpecificOutput.permissionDecisionReason)"
      }
    } catch {
      # Allow silencioso valido.
    }
  }
  if ($failed) {
    $script:Failures += "${Name}: " + ($details -join ' | ')
    Write-Output "### TEST [$($script:Count)] ${Name} : FAIL"
    foreach ($d in $details) { Write-Output "  - $d" }
  } else {
    Write-Output "### TEST [$($script:Count)] ${Name} : PASS"
  }
}

# --- Setup ---

if (-not (Test-Path $hookPath))     { Write-Error "No existe hook en $hookPath"; exit 2 }
if (-not (Test-Path $registryPath)) { Write-Error "No existe registro en $registryPath"; exit 2 }

Write-Output "=== pretool-r11-hardening.tests.ps1 ==="
Write-Output "Hook: $hookPath"
Write-Output "Registro: $registryPath"
Write-Output "Repo root: $repoRoot"
Write-Output ""

# Actor por default: 'mi-agente' (coincide con entries OK del registro).
$env:CLAUDE_AGENT_ID = 'mi-agente'
# Bandera para permitir uso de entradas is_selftest en estos tests (en runtime
# productivo el hook las rechaza con 'selftest_entry_in_production').
$env:CLAUDE_R11_ALLOW_SELFTEST = '1'
try {

  # -----------------------------------------------------------------------------
  # T01 (+): git reset --hard con authorized:<id> valido -> allow.
  # Entrada A-R11-SELFTEST-OK: critical, scope bash:git-reset, actor mi-agente, vigente.
  # -----------------------------------------------------------------------------
  $res = Invoke-Hook -Payload @{
    hook_event_name = 'PreToolUse'
    tool_name       = 'Bash'
    tool_input      = @{ command = 'git reset --hard origin/main # authorized:A-R11-SELFTEST-OK' }
    session_id      = 'test-sess-01'
    cwd             = $repoRoot
  }
  Assert-Allow -Name 'T01 (+) git-reset con authorized valido' -Result $res

  # -----------------------------------------------------------------------------
  # T02 (+): git push con authorized:<id> valido (scope includes git-push) -> allow.
  # Reutilizamos A-R11-SELFTEST-OK que incluye bash:git-* NO; aca necesitamos scope
  # distinto. Modificamos entrada: usar wildcard. Para no mutar fixture, usamos
  # otra entrada del registro: A-R11-SELFTEST-NONCRITICAL con scope write:docs/**
  # no sirve. Alternativa: test con tool Write en docs/ (ver T03).
  # Aca validamos git-push con una entrada que lo cubra. Como el fixture solo tiene
  # bash:git-reset en OK, ampliamos la expectativa: git push sin authorized valida
  # requires_auth, pero si tenemos entrada OK con scope git-reset, git-push no matchea
  # -> out_of_scope (negativo). Entonces para T02 (+) usamos git-reset otra vez con
  # scope diferente (bash:git-clean).
  #
  # NOTA: cambiamos el enfoque: T02 valida que bash:git-clean con A-R11-SELFTEST-OK
  # (cuyo scope incluye bash:git-clean) -> allow.
  # -----------------------------------------------------------------------------
  $res = Invoke-Hook -Payload @{
    hook_event_name = 'PreToolUse'
    tool_name       = 'Bash'
    tool_input      = @{ command = 'git clean -fd # authorized:A-R11-SELFTEST-OK' }
    session_id      = 'test-sess-02'
    cwd             = $repoRoot
  }
  Assert-Allow -Name 'T02 (+) git-clean con authorized valido (scope match)' -Result $res

  # -----------------------------------------------------------------------------
  # T03 (+): Write en docs/ con authorized non_critical wildcard actor -> allow.
  # Entrada A-R11-SELFTEST-NONCRITICAL: non_critical, scope write:docs/**, actor '*'.
  # Como Write no requiere authid (solo se valida si viene), y el id existe y valida,
  # debe permitirse.
  # -----------------------------------------------------------------------------
  $docsFile = Join-Path $repoRoot 'docs\nota.md'
  $res = Invoke-Hook -Payload @{
    hook_event_name = 'PreToolUse'
    tool_name       = 'Write'
    tool_input      = @{ file_path = $docsFile; content = "nota # authorized:A-R11-SELFTEST-NONCRITICAL" }
    session_id      = 'test-sess-03'
    cwd             = $repoRoot
  }
  Assert-Allow -Name 'T03 (+) Write con non_critical authorized wildcard actor' -Result $res

  # -----------------------------------------------------------------------------
  # T04 (-): git reset --hard SIN authorized:<id> -> deny (missing_authid, critical).
  # -----------------------------------------------------------------------------
  $res = Invoke-Hook -Payload @{
    hook_event_name = 'PreToolUse'
    tool_name       = 'Bash'
    tool_input      = @{ command = 'git reset --hard origin/main' }
    session_id      = 'test-sess-04'
    cwd             = $repoRoot
  }
  Assert-Deny -Name 'T04 (-) git-reset sin authorized' -Result $res -ExpectedRuleId 'R-AUTH-HARDEN' -ExpectedFailedCheckSubstr 'requiere marcador'

  # -----------------------------------------------------------------------------
  # T05 (-): git reset con authorized:<id> inexistente -> deny (authid_not_found).
  # -----------------------------------------------------------------------------
  $res = Invoke-Hook -Payload @{
    hook_event_name = 'PreToolUse'
    tool_name       = 'Bash'
    tool_input      = @{ command = 'git reset --hard origin/main # authorized:A-INEXISTENTE-999' }
    session_id      = 'test-sess-05'
    cwd             = $repoRoot
  }
  Assert-Deny -Name 'T05 (-) git-reset con authorized inexistente' -Result $res -ExpectedRuleId 'R-AUTH-HARDEN' -ExpectedFailedCheckSubstr 'authid_not_found'

  # -----------------------------------------------------------------------------
  # T06 (-): git reset con authorized:<id> expirado -> deny (expired).
  # Entrada A-R11-SELFTEST-EXPIRED tiene valid_until = 2020-01-01.
  # -----------------------------------------------------------------------------
  $res = Invoke-Hook -Payload @{
    hook_event_name = 'PreToolUse'
    tool_name       = 'Bash'
    tool_input      = @{ command = 'git reset --hard origin/main # authorized:A-R11-SELFTEST-EXPIRED' }
    session_id      = 'test-sess-06'
    cwd             = $repoRoot
  }
  Assert-Deny -Name 'T06 (-) git-reset con authorized expirado' -Result $res -ExpectedRuleId 'R-AUTH-HARDEN' -ExpectedFailedCheckSubstr 'expired'

  # -----------------------------------------------------------------------------
  # T07 (+): comando read-only (ls) sin authid -> allow silencioso.
  # -----------------------------------------------------------------------------
  $res = Invoke-Hook -Payload @{
    hook_event_name = 'PreToolUse'
    tool_name       = 'Bash'
    tool_input      = @{ command = 'ls -la' }
    session_id      = 'test-sess-07'
    cwd             = $repoRoot
  }
  Assert-Allow -Name 'T07 (+) ls read-only sin authid' -Result $res

  # -----------------------------------------------------------------------------
  # T08 (-): git reset con authorized cuyo scope NO incluye git-reset -> deny (out_of_scope).
  # Entrada A-R11-SELFTEST-OUT-OF-SCOPE tiene scope bash:npm-publish.
  # -----------------------------------------------------------------------------
  $res = Invoke-Hook -Payload @{
    hook_event_name = 'PreToolUse'
    tool_name       = 'Bash'
    tool_input      = @{ command = 'git reset --hard origin/main # authorized:A-R11-SELFTEST-OUT-OF-SCOPE' }
    session_id      = 'test-sess-08'
    cwd             = $repoRoot
  }
  Assert-Deny -Name 'T08 (-) git-reset con authorized fuera de scope' -Result $res -ExpectedRuleId 'R-AUTH-HARDEN' -ExpectedFailedCheckSubstr 'out_of_scope'

  # -----------------------------------------------------------------------------
  # T09 (-): actor del authorized distinto del CLAUDE_AGENT_ID -> deny (actor_mismatch).
  # Entrada A-R11-SELFTEST-WRONG-ACTOR tiene actor='otro-agente'.
  # -----------------------------------------------------------------------------
  $res = Invoke-Hook -Payload @{
    hook_event_name = 'PreToolUse'
    tool_name       = 'Bash'
    tool_input      = @{ command = 'git reset --hard origin/main # authorized:A-R11-SELFTEST-WRONG-ACTOR' }
    session_id      = 'test-sess-09'
    cwd             = $repoRoot
  }
  Assert-Deny -Name 'T09 (-) git-reset con actor distinto' -Result $res -ExpectedRuleId 'R-AUTH-HARDEN' -ExpectedFailedCheckSubstr 'actor_mismatch'

  # -----------------------------------------------------------------------------
  # T10 (-): metadata del tool call corrupta (JSON invalido) -> deny R-META-HARDEN.
  # -----------------------------------------------------------------------------
  $res = Invoke-HookRaw -RawBody '{this is not valid json'
  Assert-Deny -Name 'T10 (-) metadata corrupta' -Result $res -ExpectedRuleId 'R-META-HARDEN' -ExpectedFailedCheckSubstr 'corrupta'

  # -----------------------------------------------------------------------------
  # T11 (-): registro runtime ausente (override env apunta a path NO existente,
  # y si el .claude/governance/authorizations-runtime.json tampoco existe).
  # En nuestro worktree el archivo SI existe, pero podemos usar un cwd temp vacio
  # Y override env a un path inexistente para simular un repo sin registro.
  # -----------------------------------------------------------------------------
  $tmpRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("r11h-norep-" + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmpRoot -Force | Out-Null
  try {
    $env:CLAUDE_AUTHORIZATIONS_RUNTIME = Join-Path $tmpRoot 'no-existe.json'
    $res = Invoke-Hook -Payload @{
      hook_event_name = 'PreToolUse'
      tool_name       = 'Bash'
      tool_input      = @{ command = 'git reset --hard origin/main # authorized:A-R11-SELFTEST-OK' }
      session_id      = 'test-sess-11'
      cwd             = $tmpRoot
    }
    Assert-Deny -Name 'T11 (-) registro runtime ausente' -Result $res -ExpectedRuleId 'R-AUTH-HARDEN' -ExpectedFailedCheckSubstr 'registry_missing'
  } finally {
    Remove-Item Env:CLAUDE_AUTHORIZATIONS_RUNTIME -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $tmpRoot -Recurse -Force -ErrorAction SilentlyContinue
  }

  # -----------------------------------------------------------------------------
  # T12 (-): criticality_downgrade REAL.
  # Entrada A-R11-SELFTEST-DOWNGRADE: criticality='non_critical' PERO scope
  # ['bash:git-reset'] + actor 'mi-agente' + vigente. Todos los checks 1-4 pasan;
  # recien el check 5 (anti-downgrade) debe disparar fail-closed con
  # 'criticality_downgrade' porque la REGLA de git-reset es critical.
  # -----------------------------------------------------------------------------
  $res = Invoke-Hook -Payload @{
    hook_event_name = 'PreToolUse'
    tool_name       = 'Bash'
    tool_input      = @{ command = 'git reset --hard origin/main # authorized:A-R11-SELFTEST-DOWNGRADE' }
    session_id      = 'test-sess-12'
    cwd             = $repoRoot
  }
  Assert-Deny -Name 'T12 (-) criticality_downgrade (non_critical authid en op critica, scope match)' -Result $res -ExpectedRuleId 'R-AUTH-HARDEN' -ExpectedFailedCheckSubstr 'criticality_downgrade'

  # -----------------------------------------------------------------------------
  # T13 (-): entry con is_selftest=true usada en runtime productivo
  # (sin CLAUDE_R11_ALLOW_SELFTEST=1) -> deny (selftest_entry_in_production).
  # Simulacion: quitamos la bandera temporalmente antes de invocar el hook.
  # -----------------------------------------------------------------------------
  $prevFlag = $env:CLAUDE_R11_ALLOW_SELFTEST
  try {
    Remove-Item Env:CLAUDE_R11_ALLOW_SELFTEST -ErrorAction SilentlyContinue
    $res = Invoke-Hook -Payload @{
      hook_event_name = 'PreToolUse'
      tool_name       = 'Bash'
      tool_input      = @{ command = 'git reset --hard origin/main # authorized:A-R11-SELFTEST-OK' }
      session_id      = 'test-sess-13'
      cwd             = $repoRoot
    }
    Assert-Deny -Name 'T13 (-) is_selftest=true sin bandera env -> rechazo productivo' -Result $res -ExpectedRuleId 'R-AUTH-HARDEN' -ExpectedFailedCheckSubstr 'selftest_entry_in_production'
  } finally {
    if ($prevFlag) { $env:CLAUDE_R11_ALLOW_SELFTEST = $prevFlag }
  }

  # -----------------------------------------------------------------------------
  # T14 (-): Write sobre el propio registro authorizations-runtime.json sin
  # authorized:<id> -> deny (protected path + missing_authid). Guard R7 §5 #1:
  # el agente no puede modificar el registro durante runtime.
  # -----------------------------------------------------------------------------
  $registryAbs = Join-Path $repoRoot '.claude\governance\authorizations-runtime.json'
  $res = Invoke-Hook -Payload @{
    hook_event_name = 'PreToolUse'
    tool_name       = 'Write'
    tool_input      = @{ file_path = $registryAbs; content = '{"entries":{}}' }
    session_id      = 'test-sess-14'
    cwd             = $repoRoot
  }
  Assert-Deny -Name 'T14 (-) Write sobre registro protegido sin authorized:<id>' -Result $res -ExpectedRuleId 'R-AUTH-HARDEN' -ExpectedFailedCheckSubstr 'requiere marcador'

} finally {
  Remove-Item Env:CLAUDE_AGENT_ID -ErrorAction SilentlyContinue
  Remove-Item Env:CLAUDE_R11_ALLOW_SELFTEST -ErrorAction SilentlyContinue
}

Write-Output ""
Write-Output ("Total: {0} | Fallidos: {1}" -f $script:Count, $script:Failures.Count)

if ($script:Failures.Count -gt 0) {
  Write-Output "FAIL"
  foreach ($f in $script:Failures) { Write-Output "  - $f" }
  exit 1
}

Write-Output "PASS"
exit 0
