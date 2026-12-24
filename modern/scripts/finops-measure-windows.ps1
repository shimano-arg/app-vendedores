# ============================================================
# finops-measure-windows.ps1 - R23 Frente E
#
# Sampler Windows-native, lee CPU y RSS por PID via Get-Process.
# Alternativa a Docker cgroups cuando Docker Desktop no disponible.
# R23 autoriza herramientas Windows equivalentes.
# ============================================================

param(
  [int]$NextPid = 42640,
  [int]$HonoPid = 80464,
  [int]$PgPid   = 22508,
  [int]$DurationSec = 180,
  [int]$IntervalSec = 5,
  [string]$OutCsv = "scripts\logs\finops-r23-samples.csv"
)

$ErrorActionPreference = "Stop"

$cpuCount = (Get-CimInstance Win32_ComputerSystem).NumberOfLogicalProcessors
Write-Host "CPU logical cores: $cpuCount"
Write-Host "Duration: $DurationSec s, Interval: $IntervalSec s"

$pids = @{ "next"=$NextPid; "hono"=$HonoPid; "pg"=$PgPid }
foreach ($kv in $pids.GetEnumerator()) {
  $p = Get-Process -Id $kv.Value -ErrorAction SilentlyContinue
  if (-not $p) { Write-Host "WARN: PID $($kv.Value) ($($kv.Key)) not running"; exit 1 }
  Write-Host "  $($kv.Key): PID $($kv.Value) $($p.ProcessName) RSS=$([math]::Round($p.WorkingSet64/1MB,1)) MB"
}

$outDir = Split-Path -Parent $OutCsv
if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }
"timestamp,component,pid,cpu_pct,rss_mb,working_set_mb,handles,threads" | Out-File -Encoding utf8 $OutCsv

$iterations = [math]::Floor($DurationSec / $IntervalSec)
$prev = @{}
foreach ($k in $pids.Keys) {
  $p = Get-Process -Id $pids[$k]
  $prev[$k] = @{ cpu = $p.TotalProcessorTime.TotalMilliseconds; time = [DateTime]::UtcNow }
}

Write-Host "Sampling $iterations iterations..."
for ($i = 1; $i -le $iterations; $i++) {
  Start-Sleep -Seconds $IntervalSec
  $ts = (Get-Date).ToString("yyyy-MM-ddTHH:mm:ss")
  foreach ($k in $pids.Keys) {
    $p = Get-Process -Id $pids[$k] -ErrorAction SilentlyContinue
    if (-not $p) { continue }
    $nowCpu = $p.TotalProcessorTime.TotalMilliseconds
    $nowT = [DateTime]::UtcNow
    $dMs = ($nowT - $prev[$k].time).TotalMilliseconds
    $dCpu = $nowCpu - $prev[$k].cpu
    $cpuPct = if ($dMs -gt 0) { [math]::Round(($dCpu / $dMs) / $cpuCount * 100, 2) } else { 0 }
    $prev[$k] = @{ cpu = $nowCpu; time = $nowT }

    $rssMb = [math]::Round($p.WorkingSet64/1MB, 1)
    $pmMb = [math]::Round($p.PrivateMemorySize64/1MB, 1)

    $line = "$ts,$k,$($p.Id),$cpuPct,$rssMb,$pmMb,$($p.HandleCount),$($p.Threads.Count)"
    Add-Content -Path $OutCsv -Value $line
  }
  if ($i % 6 -eq 0) { Write-Host "  iter $i/$iterations ok" }
}

Write-Host "Samples written to $OutCsv"
Import-Csv $OutCsv | Group-Object component | ForEach-Object {
  $cpuAvg = ($_.Group | Measure-Object -Property cpu_pct -Average).Average
  $cpuMax = ($_.Group | Measure-Object -Property cpu_pct -Maximum).Maximum
  $rssAvg = ($_.Group | Measure-Object -Property rss_mb -Average).Average
  $rssMax = ($_.Group | Measure-Object -Property rss_mb -Maximum).Maximum
  Write-Host ("  {0,-5}  cpu avg={1,6:N2}%  max={2,6:N2}%  rss avg={3,7:N1}MB  max={4,7:N1}MB" -f $_.Name, $cpuAvg, $cpuMax, $rssAvg, $rssMax)
}
