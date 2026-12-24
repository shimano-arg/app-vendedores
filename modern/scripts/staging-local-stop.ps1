# staging-local-stop.ps1 - R19 Frente A
#
# Apagado limpio de staging local arrancado por staging-local-start.ps1.
# Envia SIGTERM (Stop-Process) a cada PID registrado + settle 2s + PG stop
# especifico via pnpm pg:stop (pg_ctl stop -m fast).
#
# Idempotente: si no hay PIDs registrados, sale sin error.

$ErrorActionPreference = 'Continue'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$modernDir = Split-Path -Parent $scriptDir
$pidFile = Join-Path $scriptDir '.staging-local.pids'

function Write-Step([string]$msg) {
    Write-Host "[staging-local-stop] $msg" -ForegroundColor Cyan
}

if (-not (Test-Path $pidFile)) {
    Write-Step 'No .staging-local.pids encontrado - nada que apagar.'
    exit 0
}

# Orden de apagado (reverso del arranque): web, api, auth-emulator, postgres.
$shutdownOrder = @('web', 'api', 'auth-emulator', 'postgres')

$pids = @{}
foreach ($line in Get-Content $pidFile) {
    if ($line -match '^([a-z-]+)=(\d+)$') {
        $pids[$Matches[1]] = [int]$Matches[2]
    }
}

foreach ($name in $shutdownOrder) {
    if (-not $pids.ContainsKey($name)) { continue }
    $procId = $pids[$name]
    Write-Step "Apagando $name (PID $procId)..."
    try {
        $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
        if ($proc) {
            # Primero probamos CloseMainWindow; si falla, Stop-Process.
            $closed = $proc.CloseMainWindow()
            Start-Sleep -Milliseconds 500
            $still = Get-Process -Id $procId -ErrorAction SilentlyContinue
            if ($still) {
                Stop-Process -Id $procId -ErrorAction SilentlyContinue
            }
            Write-Host "  $name stopped"
        } else {
            Write-Host "  $name ya no corria"
        }
    } catch {
        Write-Host "  $name error: $_"
    }
    Start-Sleep -Milliseconds 500
}

# Settle para que child processes (next/tsx/hono) se cierren solos.
Write-Step 'Settle 2s...'
Start-Sleep -Seconds 2

# PG stop explicito via pg_ctl fast (soluciona casos donde el parent tsx murio
# pero postgres.exe heredado sigue vivo).
Write-Step 'Postgres stop (pg_ctl fast)...'
Push-Location $modernDir
try {
    $pgStop = & pnpm --filter '@shimano/db' run pg:stop 2>&1
    Write-Host $pgStop
} catch {
    Write-Host "pg:stop error: $_"
}
Pop-Location

# Kill procesos huerfanos tsx/node que sigan ocupando puertos.
foreach ($port in @(3000, 3001, 5432, 9099)) {
    $tcp = Get-NetTCPConnection -LocalPort $port -ErrorAction SilentlyContinue | Where-Object { $_.State -eq 'Listen' }
    foreach ($conn in $tcp) {
        $owner = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
        if ($owner -and ($owner.ProcessName -match 'node|tsx|java|next|postgres')) {
            Write-Step "Kill huerfano $($owner.ProcessName) PID $($owner.Id) (puerto $port)"
            Stop-Process -Id $owner.Id -Force -ErrorAction SilentlyContinue
        }
    }
}

Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
Write-Step 'Apagado completo.'
