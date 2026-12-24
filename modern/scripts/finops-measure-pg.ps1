# finops-measure-pg.ps1 — R22 Frente E — sampler Postgres interno
#
# QUE MIDE:
#   - Conexiones activas por state (via pg_stat_activity) en el container shimano-postgres-local.
#   - Top queries por tiempo via pg_stat_statements (si extension habilitada).
#   - Samples cada 10 s por 20 min (120 iteraciones).
#
# COMO INTERPRETARLO:
#   - `active_conn_peak` sostenido > 50 → upgrade a `db-custom-2-7680` (100-200 conn).
#   - `active_conn_peak` 20-50 → `db-custom-1-3840` (R21 DEC-17) suficiente.
#   - `mean_exec_time` top-10 queries > 100 ms → requiere indexes nuevos (fuera de scope R22).
#
# PREREQUISITOS:
#   1. Docker Desktop corriendo con container shimano-postgres-local healthy.
#   2. Extension pg_stat_statements:
#      - Agregar a docker-compose.local.yml:
#        command: ["postgres", "-c", "shared_preload_libraries=pg_stat_statements"]
#      - Recrear container: docker compose up -d --force-recreate postgres
#      - Ejecutar una vez: docker exec shimano-postgres-local psql -U postgres -d shimano_vendedores \
#          -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements;"
#
# IMPORTANTE:
#   - NO reset pg_stat_statements durante la medicion (el delta se calcula al final).
#   - El script captura snapshot inicial y final para delta accurate.

$ErrorActionPreference = 'Stop'
$OutputEncoding = [System.Text.Encoding]::UTF8

$outConn = "modern\scripts\pg-stats-connections-R22.csv"
$outQueriesStart = "modern\scripts\pg-stats-queries-start-R22.txt"
$outQueriesEnd = "modern\scripts\pg-stats-queries-end-R22.txt"
$container = 'shimano-postgres-local'
$iterations = 120   # 120 * 10s = 1200s = 20 min
$sleepSec = 10

# Verificar container
$psOutput = docker ps --format '{{.Names}}'
if ($psOutput -notcontains $container) {
    Write-Error "Container '$container' no esta corriendo."
    exit 1
}

# Verificar extension pg_stat_statements
$extCheck = docker exec $container psql -U postgres -d shimano_vendedores -tAc "SELECT extname FROM pg_extension WHERE extname='pg_stat_statements';" 2>$null
if (-not $extCheck.Trim()) {
    Write-Warning "pg_stat_statements NO habilitado. Ejecutar:"
    Write-Warning "  docker exec $container psql -U postgres -d shimano_vendedores -c 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements;'"
    Write-Warning "y agregar shared_preload_libraries=pg_stat_statements al postgres command."
    Write-Warning "Continuando SIN query stats."
    $hasStatements = $false
} else {
    $hasStatements = $true
}

# Header CSV connections
"timestamp_utc,state,count" | Out-File -FilePath $outConn -Encoding utf8

# Snapshot inicial queries (si tenemos extension)
if ($hasStatements) {
    Write-Host "Capturing query stats snapshot BEFORE load-test..."
    docker exec $container psql -U postgres -d shimano_vendedores -c `
        "SELECT substring(query, 1, 100) AS query_preview, calls, round(total_exec_time::numeric, 2) AS total_ms, round(mean_exec_time::numeric, 2) AS mean_ms FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 20;" `
        | Out-File -FilePath $outQueriesStart -Encoding utf8
}

Write-Host "Sampling PG connections: $iterations x $sleepSec s"

for ($i = 1; $i -le $iterations; $i++) {
    $ts = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
    $connRaw = docker exec $container psql -U postgres -d shimano_vendedores -tAc `
        "SELECT state, count(*) FROM pg_stat_activity WHERE datname='shimano_vendedores' AND pid <> pg_backend_pid() GROUP BY state;"

    foreach ($line in ($connRaw -split "`n")) {
        $trimmed = $line.Trim()
        if (-not $trimmed) { continue }
        $parts = $trimmed -split '\|'
        if ($parts.Length -lt 2) { continue }
        $state = $parts[0].Trim()
        if (-not $state) { $state = 'unknown' }
        $count = $parts[1].Trim()
        "$ts,$state,$count" | Out-File -FilePath $outConn -Append -Encoding utf8
    }

    if ($i % 6 -eq 0) {
        $pct = [math]::Round(($i / $iterations) * 100, 1)
        Write-Host "[$pct%] sample $i/$iterations"
    }
    Start-Sleep -Seconds $sleepSec
}

# Snapshot final queries
if ($hasStatements) {
    Write-Host "Capturing query stats snapshot AFTER load-test..."
    docker exec $container psql -U postgres -d shimano_vendedores -c `
        "SELECT substring(query, 1, 100) AS query_preview, calls, round(total_exec_time::numeric, 2) AS total_ms, round(mean_exec_time::numeric, 2) AS mean_ms FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 20;" `
        | Out-File -FilePath $outQueriesEnd -Encoding utf8
}

Write-Host "Done. Outputs:"
Write-Host "  - $outConn (series temporal de conexiones por state)"
if ($hasStatements) {
    Write-Host "  - $outQueriesStart (top 20 queries ANTES del load-test)"
    Write-Host "  - $outQueriesEnd (top 20 queries DESPUES; diff = carga del load-test)"
}
