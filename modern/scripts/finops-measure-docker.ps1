# finops-measure-docker.ps1 — R22 Frente E — sampler segregado por container
#
# QUE MIDE:
#   - CPU %, Mem MB, Mem %, NetIO, BlockIO, PIDs por CADA container (Hono API, Next.js web, Postgres 16)
#     usando `docker stats --no-stream` cada 5 s por 20 min (240 iteraciones).
#   - Salida: CSV estructurado en modern/scripts/docker-stats-R22.csv con 1 fila por container-timestamp.
#
# COMO INTERPRETARLO:
#   - Filtrar por `container=shimano-api-local` y calcular avg/p50/p95/peak de la columna `cpu_pct`.
#   - Si avg CPU API <40% con 15 concurrent users → 1 vCPU Cloud Run es suficiente (DEC-06 R21).
#   - Si mem_mb_peak API <400 MB → 512 MB Cloud Run suficiente.
#   - PG container: si CPU <40% + mem <1.5 GB → `db-g1-small` viable; si no, `db-custom-1-3840`.
#   - web container: idem API con 1 GiB memory.
#
# PREREQUISITOS:
#   - Docker Desktop 24+ corriendo.
#   - `docker compose -f modern/infra/docker/docker-compose.local.yml up -d` ya ejecutado.
#   - Los 3 containers `shimano-postgres-local`, `shimano-api-local`, `shimano-web-local` healthy.
#
# IMPORTANTE:
#   - Este script NO genera carga (eso lo hace load-test-finops-r22.mjs desde OTRA maquina).
#   - Este script NO toca los containers; solo lee metricas cgroup.

$ErrorActionPreference = 'Stop'
$OutputEncoding = [System.Text.Encoding]::UTF8

$outFile = "modern\scripts\docker-stats-R22.csv"
$containers = @('shimano-postgres-local', 'shimano-api-local', 'shimano-web-local')
$iterations = 240  # 240 * 5s = 1200s = 20 min
$sleepSec = 5

# Verificar Docker disponible
try {
    $null = docker --version
} catch {
    Write-Error "Docker no disponible. Instalar Docker Desktop >=24 y verificar que corra."
    exit 1
}

# Verificar containers up
$psOutput = docker ps --format '{{.Names}}'
foreach ($c in $containers) {
    if ($psOutput -notcontains $c) {
        Write-Error "Container '$c' no esta corriendo. Ejecutar: docker compose -f modern/infra/docker/docker-compose.local.yml up -d"
        exit 1
    }
}

# Header CSV
"timestamp_utc,container,cpu_pct,mem_mb,mem_pct,net_in_mb,net_out_mb,block_read_mb,block_write_mb,pids" | Out-File -FilePath $outFile -Encoding utf8

Write-Host "Starting sampler: $iterations iterations x $sleepSec s = $($iterations * $sleepSec)s total"
Write-Host "Output: $outFile"

for ($i = 1; $i -le $iterations; $i++) {
    $ts = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
    $raw = docker stats --no-stream --format '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}|{{.MemPerc}}|{{.NetIO}}|{{.BlockIO}}|{{.PIDs}}' $containers

    foreach ($line in $raw) {
        $parts = $line -split '\|'
        if ($parts.Length -lt 7) { continue }
        $name = $parts[0]
        $cpuPct = ($parts[1] -replace '%', '').Trim()
        # MemUsage format: "123.4MiB / 512MiB"
        $memParts = $parts[2] -split '/'
        $memMb = ($memParts[0].Trim() -replace 'MiB|GiB|B|KiB', '').Trim()
        if ($memParts[0] -match 'GiB') { $memMb = [double]$memMb * 1024 }
        if ($memParts[0] -match 'KiB') { $memMb = [double]$memMb / 1024 }
        $memPct = ($parts[3] -replace '%', '').Trim()
        $netParts = $parts[4] -split '/'
        $netIn = ($netParts[0].Trim() -replace 'MB|GB|kB|B', '').Trim()
        $netOut = ($netParts[1].Trim() -replace 'MB|GB|kB|B', '').Trim()
        $blockParts = $parts[5] -split '/'
        $blockRead = ($blockParts[0].Trim() -replace 'MB|GB|kB|B', '').Trim()
        $blockWrite = ($blockParts[1].Trim() -replace 'MB|GB|kB|B', '').Trim()
        $pids = $parts[6].Trim()

        "$ts,$name,$cpuPct,$memMb,$memPct,$netIn,$netOut,$blockRead,$blockWrite,$pids" | Out-File -FilePath $outFile -Append -Encoding utf8
    }

    if ($i % 12 -eq 0) {
        $pct = [math]::Round(($i / $iterations) * 100, 1)
        Write-Host "[$pct%] sample $i/$iterations done"
    }
    Start-Sleep -Seconds $sleepSec
}

Write-Host "Done. $outFile tiene $($iterations * $containers.Length) filas aprox."
Write-Host "Analizar con: node modern\scripts\finops-analyze-r22.mjs"
