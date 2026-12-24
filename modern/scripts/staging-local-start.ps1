# staging-local-start.ps1 - R19 Frente A
#
# Levanta staging local reproducible SIN Docker Desktop:
#   1. PostgreSQL 16 embebido (packages/db/pg-local.ts)
#   2. Migraciones 001-032
#   3. Seed sintetico (NO datos reales)
#   4. Firebase Auth Emulator (puerto 9099)
#   5. Hono API (puerto 3001)
#   6. Next.js dev (puerto 3000)
#
# Prerequisitos: Node 20+, pnpm 9+, Java 11+ (Firebase emulator).
#
# Uso:
#   .\modern\scripts\staging-local-start.ps1
#
# Apagado limpio:
#   .\modern\scripts\staging-local-stop.ps1
#
# Reset total:
#   .\modern\scripts\staging-local-stop.ps1
#   Remove-Item -Recurse -Force modern\packages\db\.pgdata
#   .\modern\scripts\staging-local-start.ps1

$ErrorActionPreference = 'Stop'

# Rutas base (relativas al script)
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$modernDir = Split-Path -Parent $scriptDir
$repoDir = Split-Path -Parent $modernDir
$pidFile = Join-Path $scriptDir '.staging-local.pids'
$logDir = Join-Path $scriptDir 'logs'

if (-not (Test-Path $logDir)) {
    New-Item -ItemType Directory -Path $logDir | Out-Null
}

$apiLog = Join-Path $logDir 'api.log'
$webLog = Join-Path $logDir 'web.log'
$pgLog = Join-Path $logDir 'pg.log'
$emulatorLog = Join-Path $logDir 'auth-emulator.log'

# Puertos (R19 §11)
$pgPort = 5432
$authEmulatorPort = 9099
$apiPort = 3001
$webPort = 3000

# Env defaults (overridable)
$env:NODE_ENV = 'development'
$env:APP_ENV = 'dev'
$env:AUTH_MODE = 'emulator'
$env:AUTH_PROVIDER = 'test'
$env:POSTGRES_HOST = '127.0.0.1'
$env:POSTGRES_PORT = $pgPort
$env:POSTGRES_DB = 'shimano_vendedores'
$env:POSTGRES_USER = 'postgres'
$env:POSTGRES_PASSWORD = 'change_me_local_only'
$env:API_PORT = $apiPort
$env:API_HOST = '127.0.0.1'
$env:API_CORS_ORIGIN = "http://localhost:$webPort"
$env:FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:$authEmulatorPort"
$env:GCLOUD_PROJECT = 'shimano-vendedores-local-demo'
$env:NEXT_PUBLIC_API_BASE_URL = "http://localhost:$apiPort"
$env:NEXT_PUBLIC_APP_ENV = 'dev'
$env:NEXT_PUBLIC_WEB_URL = "http://localhost:$webPort"
$env:API_BASE_URL = "http://localhost:$apiPort"
# R24 P7/P9: el staging local debe leer las tablas PostgreSQL sintéticas.
# Sin esto, las rutas PG-only (por ejemplo Targets) arrancan autenticadas
# pero quedan sin repositorio y responden `db required`.
$env:USE_PG = 'true'
# R20 Frente A: habilita el Firebase Auth client-side a conectar al emulator.
$env:NEXT_PUBLIC_AUTH_EMULATOR_HOST = "127.0.0.1:$authEmulatorPort"
$env:NEXT_PUBLIC_FIREBASE_PROJECT_ID = 'shimano-vendedores-local-demo'
$env:NEXT_PUBLIC_FIREBASE_API_KEY = 'fake-api-key'

function Write-Step([string]$msg) {
    Write-Host "[staging-local] $msg" -ForegroundColor Cyan
}

function Write-Ok([string]$msg) {
    Write-Host "[staging-local] OK $msg" -ForegroundColor Green
}

function Write-Warn([string]$msg) {
    Write-Host "[staging-local] WARN $msg" -ForegroundColor Yellow
}

function Write-Fail([string]$msg) {
    Write-Host "[staging-local] FAIL $msg" -ForegroundColor Red
}

# ---------------------------------------------------------------------
# Pre-checks
# ---------------------------------------------------------------------
Write-Step 'Pre-checks: node + pnpm + java'

$nodeVersion = & node --version
if ($LASTEXITCODE -ne 0) { Write-Fail 'node no encontrado'; exit 1 }
Write-Ok "node $nodeVersion"

$pnpmVersion = & pnpm --version
if ($LASTEXITCODE -ne 0) { Write-Fail 'pnpm no encontrado'; exit 1 }
Write-Ok "pnpm $pnpmVersion"

# PS 5.1 wrappea stderr de java -version como NativeCommandError (java usa stderr para version).
# Usamos cmd /c y chequeamos el string capturado (no $LASTEXITCODE; Select-Object -First 1
# cierra el pipe y marca -1 aunque java haya corrido bien).
$javaOutput = cmd /c "java -version 2>&1"
$javaVersion = $javaOutput | Select-Object -First 1
if (-not $javaVersion -or $javaVersion -notmatch '(version|openjdk|java)') {
    Write-Fail 'java no encontrado (requerido para Firebase emulator)'
    exit 1
}
Write-Ok "java $javaVersion"

$firebaseCmd = Get-Command firebase -ErrorAction SilentlyContinue
if (-not $firebaseCmd) {
    Write-Warn 'firebase CLI no encontrado - saltearemos el emulator (auth-dev funciona sin el pero no podras loguearte).'
    $skipEmulator = $true
} else {
    $skipEmulator = $false
    Write-Ok "firebase CLI ($(& firebase --version | Select-Object -First 1))"
}

# ---------------------------------------------------------------------
# Puertos libres?
# ---------------------------------------------------------------------
function Test-PortFree([int]$port) {
    $tcp = Get-NetTCPConnection -LocalPort $port -ErrorAction SilentlyContinue
    return ($null -eq $tcp)
}

foreach ($p in @($pgPort, $apiPort, $webPort)) {
    if (-not (Test-PortFree $p)) {
        Write-Fail "Puerto $p ocupado. Corre staging-local-stop.ps1 o libera el puerto."
        exit 1
    }
}
if (-not $skipEmulator -and -not (Test-PortFree $authEmulatorPort)) {
    Write-Warn "Puerto $authEmulatorPort ocupado (auth emulator). Si es un emulator previo, correr staging-local-stop.ps1 primero."
}

# ---------------------------------------------------------------------
# PIDs tracker
# ---------------------------------------------------------------------
if (Test-Path $pidFile) { Remove-Item $pidFile -Force }

function Register-Pid([string]$name, [int]$procId) {
    Add-Content -Path $pidFile -Value "$name=$procId"
}

# ---------------------------------------------------------------------
# 0) Build workspace packages (shared + db) para que tsx watch resuelva
#    @shimano/shared y @shimano/db via dist/. Idempotente; si el dist
#    existe, tsc reutiliza cache.
# ---------------------------------------------------------------------
Write-Step 'Building workspace packages (@shimano/shared + @shimano/db)...'
Push-Location $modernDir
& pnpm --filter '@shimano/shared' --filter '@shimano/db' build 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) {
    Write-Fail 'Workspace package build fallo'
    Pop-Location
    exit 1
}
Pop-Location
Write-Ok 'Workspace packages compilados'

# ---------------------------------------------------------------------
# 1) Postgres (pnpm --filter @shimano/db run pg:start)
# ---------------------------------------------------------------------
Write-Step 'Arrancando Postgres embebido (16.16 UTF8/locale=C)...'
$pgProc = Start-Process -FilePath 'cmd.exe' `
    -ArgumentList @('/c', 'pnpm', '--filter', '@shimano/db', 'run', 'pg:start') `
    -WorkingDirectory $modernDir `
    -RedirectStandardOutput $pgLog `
    -RedirectStandardError (Join-Path $logDir 'pg.err.log') `
    -NoNewWindow -PassThru
Register-Pid 'postgres' $pgProc.Id

# Poll hasta que PG acepte conexiones
$pgReady = $false
for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 1500
    try {
        $tcp = Test-NetConnection -ComputerName '127.0.0.1' -Port $pgPort -InformationLevel Quiet -WarningAction SilentlyContinue
        if ($tcp) {
            # Verificar que el log diga READY (pg-local.ts emite "[pg-local] READY.")
            # o "ready to accept connections" (postgres stdout directo).
            if (Test-Path $pgLog) {
                $logText = Get-Content $pgLog -Raw -ErrorAction SilentlyContinue
                if ($logText -and ($logText -match 'ready to accept connections' -or $logText -match '\[pg-local\] READY')) {
                    $pgReady = $true
                    break
                }
            } else {
                # Si no hay archivo pg.log pero TCP responde, asumir ready tras 3 chequeos.
                if ($i -ge 3) { $pgReady = $true; break }
            }
        }
    } catch { }
}

if (-not $pgReady) {
    Write-Fail 'Postgres no arranco en 60s. Revisar logs/pg.log'
    exit 1
}
Write-Ok "Postgres listo en 127.0.0.1:$pgPort"

# PG puede emitir "ready to accept connections" mientras aun esta en recovery
# ("the database system is starting up"). Esperar extra antes de migrate.
Write-Step 'Esperando que PG termine recovery (8s)...'
Start-Sleep -Seconds 8
Write-Ok 'PG debe aceptar queries'

# ---------------------------------------------------------------------
# 2) Migraciones
# ---------------------------------------------------------------------
Write-Step 'Aplicando migraciones 001-032...'
$migrateRes = & pnpm --filter '@shimano/db' run migrate 2>&1
if ($LASTEXITCODE -ne 0) {
    Write-Host $migrateRes
    Write-Fail 'Migraciones fallaron'
    exit 1
}
Write-Ok 'Migraciones aplicadas'

# ---------------------------------------------------------------------
# 3) Seed sintetico
# ---------------------------------------------------------------------
Write-Step 'Sembrando dataset sintetico (NO datos reales)...'
$seedScript = Join-Path $scriptDir 'staging-seed-synthetic.ts'
$seedRes = & pnpm --filter '@shimano/db' exec tsx $seedScript 2>&1
if ($LASTEXITCODE -ne 0) {
    Write-Host $seedRes
    Write-Warn 'Seed fallo o ya corrio (idempotente). Continuo.'
} else {
    Write-Ok 'Seed sintetico OK'
}

# ---------------------------------------------------------------------
# 4) Firebase Auth Emulator (opcional)
# ---------------------------------------------------------------------
if (-not $skipEmulator) {
    Write-Step "Arrancando Firebase Auth Emulator en :$authEmulatorPort..."
    $emulatorProc = Start-Process -FilePath 'cmd.exe' `
        -ArgumentList @('/c', 'firebase', 'emulators:start', '--only', 'auth', '--project', 'shimano-vendedores-local-demo') `
        -WorkingDirectory $repoDir `
        -RedirectStandardOutput $emulatorLog `
        -RedirectStandardError (Join-Path $logDir 'auth-emulator.err.log') `
        -NoNewWindow -PassThru
    Register-Pid 'auth-emulator' $emulatorProc.Id

    $emReady = $false
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 1500
        $tcp = Test-NetConnection -ComputerName '127.0.0.1' -Port $authEmulatorPort -InformationLevel Quiet -WarningAction SilentlyContinue
        if ($tcp) { $emReady = $true; break }
    }
    if (-not $emReady) {
        Write-Warn 'Auth emulator no arranco en 45s. API seguira (/me rechazara tokens hasta levantarlo).'
    } else {
        Write-Ok "Auth emulator listo en 127.0.0.1:$authEmulatorPort"
    }
}

# ---------------------------------------------------------------------
# 5) Hono API
# ---------------------------------------------------------------------
Write-Step "Arrancando Hono API en :$apiPort..."
$apiProc = Start-Process -FilePath 'cmd.exe' `
    -ArgumentList @('/c', 'pnpm', '--filter', '@shimano/api', 'run', 'dev') `
    -WorkingDirectory $modernDir `
    -RedirectStandardOutput $apiLog `
    -RedirectStandardError (Join-Path $logDir 'api.err.log') `
    -NoNewWindow -PassThru
Register-Pid 'api' $apiProc.Id

$apiReady = $false
for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 1500
    try {
        $res = Invoke-WebRequest -Uri "http://127.0.0.1:$apiPort/api/health" -UseBasicParsing -TimeoutSec 2 -ErrorAction SilentlyContinue
        if ($res.StatusCode -eq 200) { $apiReady = $true; break }
    } catch { }
}
if (-not $apiReady) {
    Write-Fail 'API no respondio /api/health en 60s. Revisar logs/api.log'
    exit 1
}
Write-Ok "API listo: http://localhost:$apiPort/api/health"

# ---------------------------------------------------------------------
# 6) Next.js dev
# ---------------------------------------------------------------------
Write-Step "Arrancando Next.js dev en :$webPort..."
$webProc = Start-Process -FilePath 'cmd.exe' `
    -ArgumentList @('/c', 'pnpm', '--filter', '@shimano/web', 'run', 'dev') `
    -WorkingDirectory $modernDir `
    -RedirectStandardOutput $webLog `
    -RedirectStandardError (Join-Path $logDir 'web.err.log') `
    -NoNewWindow -PassThru
Register-Pid 'web' $webProc.Id

$webReady = $false
for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 2000
    try {
        $res = Invoke-WebRequest -Uri "http://127.0.0.1:$webPort/" -UseBasicParsing -TimeoutSec 2 -ErrorAction SilentlyContinue
        if ($res.StatusCode -ge 200 -and $res.StatusCode -lt 500) { $webReady = $true; break }
    } catch { }
}
if (-not $webReady) {
    Write-Warn 'Web no respondio en 120s. Revisar logs/web.log (Next compila la primera vez).'
} else {
    Write-Ok "Web listo: http://localhost:$webPort"
}

# ---------------------------------------------------------------------
# Health checks post-arranque
# ---------------------------------------------------------------------
Write-Step 'Health checks:'
try {
    $h = Invoke-RestMethod -Uri "http://127.0.0.1:$apiPort/api/health" -TimeoutSec 5
    Write-Host "  GET /api/health -> $($h | ConvertTo-Json -Compress)"
} catch {
    Write-Fail "  GET /api/health fallo: $_"
}

# ---------------------------------------------------------------------
# Resumen + instrucciones
# ---------------------------------------------------------------------
Write-Host ''
Write-Host '============================================================' -ForegroundColor Green
Write-Host '  STAGING LOCAL ARRIBA' -ForegroundColor Green
Write-Host '============================================================' -ForegroundColor Green
Write-Host "  Web UI    : http://localhost:$webPort"
Write-Host "  API       : http://localhost:$apiPort"
Write-Host "  Health    : http://localhost:$apiPort/api/health"
if (-not $skipEmulator) {
    Write-Host "  Auth emu  : http://127.0.0.1:$authEmulatorPort"
}
Write-Host "  Postgres  : 127.0.0.1:$pgPort db=shimano_vendedores"
Write-Host ''
Write-Host '  Crear usuario propietario + obtener idToken:'
Write-Host "    pnpm staging:local:create-user"
Write-Host ''
Write-Host '  Apagado limpio:'
Write-Host '    pnpm staging:local:stop'
Write-Host ''
Write-Host "  Logs: $logDir"
Write-Host "  PIDs: $pidFile"
Write-Host '============================================================' -ForegroundColor Green
