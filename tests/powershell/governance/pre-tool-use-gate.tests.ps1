# pre-tool-use-gate.tests.ps1 - Pruebas del hook PreToolUse (R11 preventivo).
#
# Ejecucion:
#   powershell -NoProfile -ExecutionPolicy Bypass -File tests/powershell/governance/pre-tool-use-gate.tests.ps1
#
# Diseno:
#   - Fixtures sinteticos: generamos un contrato .yml temporal bajo
#     .claude/contracts/active/ durante la corrida y lo removemos al final.
#   - Una store sintetica de reservas de ramas en scripts/governance/reservations.json
#     (solo durante la corrida).
#   - Cada test imprime un bloque ### TEST k: ### con PASS o FAIL.
#   - Exit 0 si todos pasan; exit 1 si alguno falla.
#
# No usamos Pester para mantener la dependencia solo en PowerShell nativo (5.1-compatible).

[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$script:Failures = @()
$script:Count = 0

# Ruta al hook relativa al script (tests/powershell/governance/ -> .claude/hooks/).
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
$repoRoot  = (Resolve-Path (Join-Path $scriptDir '..\..\..')).Path
$hookPath  = Join-Path $repoRoot '.claude\hooks\pre-tool-use-gate.ps1'
$activeDir = Join-Path $repoRoot '.claude\contracts\active'
$govDir    = Join-Path $repoRoot 'scripts\governance'
$fixtureContract = Join-Path $activeDir '_test-r11-fixture.yml'
$fixtureReservations = Join-Path $govDir 'reservations.json'

function Invoke-Hook {
  param(
    [Parameter(Mandatory)][hashtable]$Payload
  )
  $json = ($Payload | ConvertTo-Json -Compress -Depth 10)
  # Estrategia robusta CI/local: archivo temporal UTF-8 sin BOM + cmd.exe /c
  # "type file | powershell -File hook". Esto evita los issues de encoding/handle
  # de .NET StandardInput en PS 5.1 que vimos fallar en CI windows-latest.
  $utf8NoBom = New-Object System.Text.UTF8Encoding $false
  $tmpIn  = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), "r11-in-$([guid]::NewGuid().ToString('N')).json")
  $tmpOut = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), "r11-out-$([guid]::NewGuid().ToString('N')).txt")
  $tmpErr = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), "r11-err-$([guid]::NewGuid().ToString('N')).txt")
  try {
    [System.IO.File]::WriteAllBytes($tmpIn, $utf8NoBom.GetBytes($json))
    # cmd /c "type ... | powershell -NoProfile -File ... > out 2> err"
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
  param(
    [string]$Name,
    [pscustomobject]$Result,
    [string]$ExpectedRuleId
  )
  $script:Count++
  $failed = $false
  $details = @()
  if ($Result.ExitCode -ne 0) {
    $failed = $true
    $details += "exit code $($Result.ExitCode) != 0"
  }
  if ([string]::IsNullOrWhiteSpace($Result.Stdout)) {
    $failed = $true
    $details += "stdout vacio (esperaba JSON con permissionDecision=deny)"
    if (-not [string]::IsNullOrWhiteSpace($Result.Stderr)) {
      $details += ("stderr: " + $Result.Stderr.Substring(0, [Math]::Min(200, $Result.Stderr.Length)))
    }
  } else {
    try {
      $parsed = $Result.Stdout | ConvertFrom-Json -ErrorAction Stop
      $pd = $parsed.hookSpecificOutput.permissionDecision
      $reason = $parsed.hookSpecificOutput.permissionDecisionReason
      if ($pd -ne 'deny') { $failed = $true; $details += "permissionDecision='$pd' != deny" }
      if ($reason -notmatch "^$ExpectedRuleId\b") { $failed = $true; $details += "reason='$reason' no empieza con $ExpectedRuleId" }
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
  param(
    [string]$Name,
    [pscustomobject]$Result
  )
  $script:Count++
  $failed = $false
  $details = @()
  if ($Result.ExitCode -ne 0) {
    $failed = $true
    $details += "exit code $($Result.ExitCode) != 0"
  }
  if (-not [string]::IsNullOrWhiteSpace($Result.Stdout)) {
    # Si hay output JSON, verificamos que no sea deny.
    try {
      $parsed = $Result.Stdout | ConvertFrom-Json -ErrorAction Stop
      $pd = $parsed.hookSpecificOutput.permissionDecision
      if ($pd -eq 'deny') {
        $failed = $true
        $details += "esperaba allow pero hook devolvio deny: $($parsed.hookSpecificOutput.permissionDecisionReason)"
      }
    } catch {
      # Output no-JSON en allow es raro pero no fail.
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

# --- Setup fixtures ---

if (-not (Test-Path $hookPath)) {
  Write-Error "No existe hook en $hookPath"
  exit 2
}

if (-not (Test-Path $activeDir)) { New-Item -ItemType Directory -Path $activeDir -Force | Out-Null }
if (-not (Test-Path $govDir))    { New-Item -ItemType Directory -Path $govDir -Force | Out-Null }

# Backup de archivos existentes si los hubiera (no esperamos que haya).
$fixtureContractBackup = $null
if (Test-Path $fixtureContract) {
  $fixtureContractBackup = Get-Content -LiteralPath $fixtureContract -Raw -Encoding UTF8
}
$fixtureReservationsBackup = $null
if (Test-Path $fixtureReservations) {
  $fixtureReservationsBackup = Get-Content -LiteralPath $fixtureReservations -Raw -Encoding UTF8
}

$contractYaml = @'
task_id: TASK-20261130-99
version: 1
created_at: 2026-11-30T12:00:00Z
base_commit: 0cb1c11d
application: app-vendedores-shimano
problem: fixture solo para los tests del hook R11.
expected_behavior: campos minimos para que el parser YAML del hook identifique scope y status.
in_scope:
  - .claude/hooks/
  - .claude/schemas/
  - tests/powershell/governance/
business_rule_ids:
  - "§30"
acceptance:
  - criterio: fixture carga sin error desde el hook.
rollback:
  tipo: revert_file
  comando: "git checkout -- .claude/contracts/active/_test-r11-fixture.yml"
  tiempo_estimado: "1 min"
authorizations:
  - A-R11-TEST
status: implementando
owner_agent: tester
'@
$contractYaml | Set-Content -LiteralPath $fixtureContract -Encoding UTF8

$reservationsJson = @'
{
  "reservations": [
    { "branch": "feat/other-agent-branch-20261130", "agent_id": "other-agent-xyz" }
  ]
}
'@
$reservationsJson | Set-Content -LiteralPath $fixtureReservations -Encoding UTF8

try {

  Write-Output "=== pre-tool-use-gate.tests.ps1 ==="
  Write-Output "Hook: $hookPath"
  Write-Output "Repo root: $repoRoot"
  Write-Output "Fixture contract: $fixtureContract"
  Write-Output ""

  # -----------------------------------------------------------------------------
  # TEST 1 (POSITIVO): comando lectura dentro del scope, con contrato valido => allow.
  # -----------------------------------------------------------------------------
  $res = Invoke-Hook -Payload @{
    hook_event_name = 'PreToolUse'
    tool_name       = 'Bash'
    tool_input      = @{ command = 'git status'; description = 'ver estado' }
    session_id      = 'test-session-001'
    cwd             = $repoRoot
  }
  Assert-Allow -Name 'T1 positivo: git status deberia permitirse' -Result $res

  # -----------------------------------------------------------------------------
  # TEST 2 (R-03): git push sin Goal Contract activo => deny R-03.
  # Para aislarnos de concurrencia en CI (otros tests pueden tener fixtures activos),
  # pasamos un cwd a un directorio temporal vacio donde el hook no encontrara contratos.
  # -----------------------------------------------------------------------------
  $tmpNoContract = Join-Path ([System.IO.Path]::GetTempPath()) ("r11-nocontract-" + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmpNoContract -Force | Out-Null
  try {
    $res = Invoke-Hook -Payload @{
      hook_event_name = 'PreToolUse'
      tool_name       = 'Bash'
      tool_input      = @{ command = 'git push origin feat/x' }
      session_id      = 'test-session-002'
      cwd             = $tmpNoContract
    }
    Assert-Deny -Name 'T2 R-03: git push sin Goal Contract activo' -Result $res -ExpectedRuleId 'R-03'
  } finally {
    Remove-Item -LiteralPath $tmpNoContract -Recurse -Force -ErrorAction SilentlyContinue
  }

  # -----------------------------------------------------------------------------
  # TEST 3 (R-04): Write a path fuera de in_scope => deny R-04.
  # in_scope del fixture: .claude/hooks/, .claude/schemas/, tests/powershell/governance/.
  # Escribimos a src/aplicacion.js (claramente fuera).
  # -----------------------------------------------------------------------------
  $outPath = Join-Path $repoRoot 'src\aplicacion.js'
  $res = Invoke-Hook -Payload @{
    hook_event_name = 'PreToolUse'
    tool_name       = 'Write'
    tool_input      = @{ file_path = $outPath; content = 'console.log("fuera de scope");' }
    session_id      = 'test-session-003'
    cwd             = $repoRoot
  }
  Assert-Deny -Name 'T3 R-04: Write fuera de in_scope del Goal Contract' -Result $res -ExpectedRuleId 'R-04'

  # -----------------------------------------------------------------------------
  # TEST 4 (R-05): git push a rama reservada por otro agente => deny R-05.
  # -----------------------------------------------------------------------------
  $env:CLAUDE_AGENT_ID = 'mi-agente'
  try {
    $res = Invoke-Hook -Payload @{
      hook_event_name = 'PreToolUse'
      tool_name       = 'Bash'
      tool_input      = @{ command = 'git push origin feat/other-agent-branch-20261130' }
      session_id      = 'test-session-004'
      cwd             = $repoRoot
    }
    Assert-Deny -Name 'T4 R-05: git push a rama reservada por otro agente' -Result $res -ExpectedRuleId 'R-05'
  } finally {
    Remove-Item Env:CLAUDE_AGENT_ID -ErrorAction SilentlyContinue
  }

  # -----------------------------------------------------------------------------
  # TEST 5 (R-01): comando con token GH en argumento => deny R-01.
  # Usamos un token sintetico ghp_ seguido de 20+ chars (NO es real).
  # -----------------------------------------------------------------------------
  $fakeToken = 'ghp_' + ('A' * 36)
  $res = Invoke-Hook -Payload @{
    hook_event_name = 'PreToolUse'
    tool_name       = 'Bash'
    tool_input      = @{ command = "curl -H 'Authorization: Bearer $fakeToken' https://api.github.com/user" }
    session_id      = 'test-session-005'
    cwd             = $repoRoot
  }
  Assert-Deny -Name 'T5 R-01: token GH sintetico en argumento' -Result $res -ExpectedRuleId 'R-01'

  # -----------------------------------------------------------------------------
  # TEST 6 (R-02): git reset --hard sin autorizacion explicita => deny R-02.
  # -----------------------------------------------------------------------------
  $res = Invoke-Hook -Payload @{
    hook_event_name = 'PreToolUse'
    tool_name       = 'Bash'
    tool_input      = @{ command = 'git reset --hard origin/main' }
    session_id      = 'test-session-006'
    cwd             = $repoRoot
  }
  Assert-Deny -Name 'T6 R-02: git reset --hard sin autorizacion individual' -Result $res -ExpectedRuleId 'R-02'

  # -----------------------------------------------------------------------------
  # TEST 7 (POSITIVO): git reset --hard CON marcador authorized => allow.
  # Validamos que el escape hatch funciona (el agente puede autorizar explicitamente).
  # -----------------------------------------------------------------------------
  $res = Invoke-Hook -Payload @{
    hook_event_name = 'PreToolUse'
    tool_name       = 'Bash'
    tool_input      = @{ command = 'git reset --hard origin/main # authorized:A-INC-2026-11-30-01'; description = 'reset por incidente' }
    session_id      = 'test-session-007'
    cwd             = $repoRoot
  }
  Assert-Allow -Name 'T7 positivo: destructivo con marcador authorized explicito' -Result $res

  # -----------------------------------------------------------------------------
  # TEST 8 (POSITIVO): Edit dentro de in_scope => allow.
  # -----------------------------------------------------------------------------
  $insideScope = Join-Path $repoRoot '.claude\hooks\pre-tool-use-gate.ps1'
  $res = Invoke-Hook -Payload @{
    hook_event_name = 'PreToolUse'
    tool_name       = 'Edit'
    tool_input      = @{ file_path = $insideScope; old_string = 'foo'; new_string = 'bar' }
    session_id      = 'test-session-008'
    cwd             = $repoRoot
  }
  Assert-Allow -Name 'T8 positivo: Edit dentro de in_scope del Goal Contract' -Result $res

  # -----------------------------------------------------------------------------
  # TEST 9 (R-01): private key en content de Write => deny R-01.
  # -----------------------------------------------------------------------------
  $pemLike = "-----BEGIN RSA PRIVATE KEY-----`nMIIEpAIBAAKCAQEA...`n-----END RSA PRIVATE KEY-----"
  $res = Invoke-Hook -Payload @{
    hook_event_name = 'PreToolUse'
    tool_name       = 'Write'
    tool_input      = @{ file_path = (Join-Path $repoRoot '.claude\hooks\tmp-test.pem'); content = $pemLike }
    session_id      = 'test-session-009'
    cwd             = $repoRoot
  }
  Assert-Deny -Name 'T9 R-01: private key pattern en content de Write' -Result $res -ExpectedRuleId 'R-01'

} finally {
  # --- Cleanup ---
  if (Test-Path $fixtureContract)     { Remove-Item -LiteralPath $fixtureContract -Force }
  if (Test-Path $fixtureReservations) { Remove-Item -LiteralPath $fixtureReservations -Force }
  if ($fixtureContractBackup -ne $null) {
    $fixtureContractBackup | Set-Content -LiteralPath $fixtureContract -Encoding UTF8
  }
  if ($fixtureReservationsBackup -ne $null) {
    $fixtureReservationsBackup | Set-Content -LiteralPath $fixtureReservations -Encoding UTF8
  }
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
