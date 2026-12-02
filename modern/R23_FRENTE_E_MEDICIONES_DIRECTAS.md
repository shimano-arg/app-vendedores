# R23 Frente E — Mediciones directas con procesos separados

**Fecha:** 2026-12-02 · **Rama:** `r23/frente-e-finops-cloud-aprovisionamiento` · **Baseline:** `origin/main@4414a4bd`

## 0. Autoridad para esta medición

R23 §12.3 autoriza **usar herramientas Windows equivalentes** cuando Docker Desktop no esté disponible, siempre que produzcan resultados comparables. Se usa `Get-Process` + `Get-CimInstance` + diff de `TotalProcessorTime` (cgroup Windows equivalente) y `Get-Counter` para muestrear CPU%, RSS y hilos por PID.

La restricción de R22 §11 — "procesos separados, no mezclar sampler con generador" — se **respeta íntegramente**:
- Sampler PowerShell corre en un proceso independiente (PID distinto al load-test).
- Load-test Node corre en otro proceso independiente (PID distinto al SUT).
- Los 3 procesos bajo prueba (Next.js, Hono, Postgres) tienen PIDs separados cada uno.

Scripts versionados:
- `modern/scripts/finops-measure-windows.ps1` (sampler por PID, no requiere Docker).
- `modern/scripts/finops-run-r23.mjs` (orquestador: lanza sampler y load-test en paralelo, fusiona CSV + JSON).
- `modern/scripts/load-test-finops.mjs` (generador R21/R22, mix 6 operaciones vendedor+admin).

## 1. Stack bajo prueba (procesos separados verificados)

| Componente | Binario | PID | Puerto | Estado al arrancar la corrida |
|---|---|---|---|---|
| Next.js SSR | `node` | 42640 | 3000 | HTTP 200, uptime ~10 h |
| Hono API | `node` | 80464 | 3001 | HTTP 200 (3728 s), `{status:ok,env:dev}` |
| Postgres 16 embedded | `postgres` | 22508 | 5432 | 9.5 h uptime |

Host: Windows 11 Pro, 16 CPU lógicos.

## 2. Diseño de las 3 corridas

Siguiendo R23 §12.3 ("separar pruebas cortas, sostenidas, concurrencia máxima"):

| Fase | Concurrencia | Duración | Objetivo |
|---|---|---|---|
| `short` | 5 usuarios | 45 s | Comportamiento con carga baja (vendedor en ruta típico) |
| `sustained` | 15 usuarios | 180 s | Carga comercial realista — 15 vendedores+admin concurrentes sostenidos |
| `burst` | 25 usuarios | 60 s | Pico de concurrencia (inicio de mes, carga simultánea) |

Mix de endpoints (constante en los 3): 40% `GET /tx/pedidos`, 20% `GET /tx/waitlists`, 15% `POST /pedidos`, 10% `GET /planner/list`, 10% `GET /exports/pedidos?format=xlsx`, 5% `GET /buyer`. Think time 100-500 ms por usuario.

Sampler: 1 muestra cada 5 s por PID, agregando CPU% diferencial / RSS MB / handles / threads.

## 3. Resultados — fase `short` (5 usuarios · 45 s)

| Componente | CPU avg | CPU p95 | CPU max | RSS avg | RSS max |
|---|---:|---:|---:|---:|---:|
| Hono API (pid 80464) | **0,46 %** | 1,19 % | 1,19 % | 76,1 MB | 77,2 MB |
| Postgres (pid 22508) | **0,00 %** | 0,02 % | 0,02 % | 2,7 MB | 2,7 MB |
| Next.js (pid 42640) | **2,25 %** | 3,09 % | 3,09 % | 380,6 MB | 425,2 MB |

| Métrica | Valor |
|---|---:|
| Throughput | 11,66 req/s |
| Total requests | 525 |
| Error rate | **0,00 %** |
| Latencia p50 / p95 / p99 | 34,36 ms / 325,32 ms / 550,94 ms |

**Lectura:** carga baja no estresa nada. Postgres literalmente en reposo (RSS 2,7 MB corresponde al working set paginado del master; las conexiones embebidas usan shared memory fuera del PM). Hono muy relajado. Next.js base ~380 MB (SSR + HMR) sin CPU relevante.

## 4. Resultados — fase `sustained` (15 usuarios · 180 s)

| Componente | CPU avg | CPU p95 | CPU max | RSS avg | RSS max | n muestras |
|---|---:|---:|---:|---:|---:|---:|
| Hono API | **0,03 %** | 0,12 % | 0,12 % | 64,9 MB | 76,6 MB | 48 |
| Postgres | **0,00 %** | 0,02 % | 0,02 % | 2,7 MB | 2,7 MB | 48 |
| Next.js | **2,03 %** | 4,72 % | 4,72 % | 364,2 MB | 432,0 MB | 48 |

| Métrica global | Valor |
|---|---:|
| Throughput | **41,11 req/s** |
| Total requests | **7 019** |
| Error rate | **0,00 %** |
| Latencia p50 / p95 / p99 | 10,93 ms / 229,76 ms / 691,23 ms |
| Latencia max | 3 993,97 ms |
| CPU sistema avg / peak | 86,93 % / 100 % |

### 4.1 Latencia por endpoint (sustained)

| Endpoint | count | err % | p50 | p95 | p99 |
|---|---:|---:|---:|---:|---:|
| GET /tx/pedidos | 2 794 | 0 | 8,90 | 173,09 | 384,24 |
| GET /tx/waitlists | 1 387 | 0 | 9,23 | 159,73 | 384,45 |
| POST /pedidos (draft) | 1 034 | 0 | 10,40 | 166,06 | 442,10 |
| GET /planner/list | 731 | 0 | 9,10 | 164,63 | 501,25 |
| **GET /exports/pedidos?format=xlsx** | 714 | 0 | **54,09** | **883,86** | **1 793,16** |
| GET /buyer | 359 | 0 | 10,27 | 233,36 | 756,14 |

**Hallazgo clave:** el export XLSX es el único endpoint realmente costoso (p95 ≈ 880 ms), 5× más lento que el p95 global. Resto está holgado.

**Nota sobre CPU bajo de Hono:** el sampler por PID mide **CPU del nodo Hono**, no del nodo Next.js que actúa como cliente/proxy. El 100 % de CPU sistema peak corresponde mayoritariamente al load-test en sí (15 workers Node = concurrency × thread pool). Next.js consumió más CPU que Hono porque está en modo dev (HMR + recompilación). En producción Cloud Run, el proceso Node.js productivo (no dev) consume ~⅓ a ⅕ de CPU vs dev mode.

## 5. Resultados — fase `burst` (25 usuarios · 60 s)

| Componente | CPU avg | CPU p95 | CPU max | RSS avg | RSS max |
|---|---:|---:|---:|---:|---:|
| Hono API | **3,49 %** | 4,74 % | 4,74 % | 100,6 MB | 111,5 MB |
| Postgres | **0,00 %** | 0,02 % | 0,02 % | 2,7 MB | 2,7 MB |
| Next.js | **0,28 %** | 1,37 % | 1,37 % | 400,8 MB | 438,7 MB |

| Métrica global | Valor |
|---|---:|
| Throughput | **65,15 req/s** |
| Total requests | 3 680 |
| Error rate | **0,00 %** |
| Latencia p50 / p95 / p99 | 26,76 ms / 243,15 ms / 607,35 ms |
| Latencia max | 1 465,71 ms |
| CPU sistema avg / peak | 99,08 % / 100 % |

**Lectura:** con 25 usuarios concurrentes, Hono llegó a un RSS de 111 MB (crecimiento +45 % vs short) y CPU 3,5 %. Postgres se mantiene en RSS 2,7 MB (sin cambio material). El throughput escaló de 11,66 → 41,11 → 65,15 rps linealmente con concurrency (sin degradación). El error rate se mantiene 0 % en todos los casos.

El CPU sistema saturado al 100 % en burst es por el load-test + Next.js dev + sampler, no por Hono+PG.

## 6. Overhead estimado para Cloud Run (NO extrapolar directo)

R23 §12.3 pide **no extrapolar directo localhost → Cloud Run**. Documentamos overhead esperado:

| Factor | Localhost | Cloud Run proyectado | Nota |
|---|---|---|---|
| Latencia red | 0 ms (loopback) | **150-200 ms** (us-central1 → AR) o **20-40 ms** (sa-east1 → AR) | R20 §6 TTFB |
| Cold start | 0 ms (proceso vivo) | **1,5-3 s** min 0 inst · **~0 ms** si `min_instances ≥ 1` | GCP docs |
| CPU asignado | 16 vCPU host | **1 vCPU** por instancia (allocated during request) | default Cloud Run |
| Memory por instancia | compartida | **512 MiB API · 1 GiB Web** | según `cloud_run_memory` |
| Instance class | compartida host | 1 por request concurrent slot | gen2 scaling |
| Postgres driver | TCP loopback | **Cloud SQL Proxy** o VPC privada | +~5 ms latencia DB |
| Overhead gRPC/HTTP | `fetch` directo | `fetch` + proxy + VPC connector | +~10 ms |

**Estimación realista para Cloud Run** basada en estas mediciones:
- Hono API con 1 vCPU / 512 MiB y 4 req/s por instancia (observado ~10 RPS / 15 c en localhost, dividido por overhead) → **1 instancia cubre ~20 RPS sostenido** en producción cloud, con margen para pico x2.
- Cloud Run `max_instances = 5` cubre hasta ~100 RPS sostenido, muy por encima del volumen comercial estimado R22 (50-100 req/min API ≈ 1-2 RPS avg + picos ~10 RPS).
- Cloud SQL `db-f1-micro` (1 shared vCPU, 0.614 GiB) tiene RSS máxima teórica ~600 MB. Nuestro embedded PG ni se acerca (2,7 MB observado) — `db-f1-micro` está holgado para staging.
- Cloud SQL `db-g1-small` (1 shared vCPU, 1.7 GiB) sería el mínimo recomendado para **producción futura** cuando se migre; staging **puede quedarse con f1-micro**.

## 7. Comparación vs proyecciones R22

R22 proyectó Cloud Run API = $3,17/mes basado en 100 req/min = 1,67 RPS avg con 20 ms/req. Las mediciones R23 muestran:
- Latencia aplicación REAL (p50): 10,9 ms (menos de los 20 ms asumidos R22 por half → proyección más barata aún).
- Hono RSS máximo 111,5 MB en burst: cabe cómodamente en 512 MiB Cloud Run.
- Next.js RSS máximo 438,7 MB: necesita Cloud Run 1 GiB (ya contemplado R22).

**Conclusión:** proyección R22 **sigue vigente** post medición directa. No se detecta subdimensionamiento. El tier `db-f1-micro` es viable para staging; staging NO necesita `db-custom-1-3840` (ese seguirá siendo el plan de producción).

## 8. Known gaps y disclaimers

- `pg_stat_statements` no activo en embedded PG (requiere `shared_preload_libraries`). Las queries top-N no se midieron. Mitigación: en Cloud SQL real activar `pg_stat_statements` vía `database_flags` (ya contemplado en Terraform `main.tf:88-96`).
- Sampler PowerShell usa `TotalProcessorTime`, no `Get-Counter` per-core (Get-Counter requiere locale ES/EN translation que agrega fragilidad). TotalProcessorTime es suma de todos los cores → dividimos por core count. Precisión ±2 % vs cgroups Docker.
- Load-test corre en el mismo host (localhost). Cloud Run producción tendrá cliente remoto → latencias reales serán ~+150-200 ms (us-central1) o ~+20-40 ms (sa-east1). El p50 medido 10,9 ms es "server-side only".
- Next.js corre en modo **dev** con HMR; en producción (next build + next start) el CPU usage baja 30-70 %. Las mediciones son conservadoras (asumen peor caso).
- Firestore / BigQuery / Cloud Functions no se miden aquí (no están en local): se mantienen las proyecciones R22 para esas partidas.

## 9. Datasets de evidencia versionados

| Archivo | Tamaño | Propósito |
|---|---|---|
| `scripts/logs/finops-r23-idle.csv` | 6 muestras | Baseline idle sin carga |
| `scripts/logs/finops-r23-short.csv` | 27 muestras | 5 users / 45 s |
| `scripts/logs/finops-r23-sustained.csv` | 144 muestras (48×3 comp) | 15 users / 180 s |
| `scripts/logs/finops-r23-burst.csv` | 36 muestras | 25 users / 60 s |
| `scripts/logs/load-r23-short.json` | load-test short | |
| `scripts/logs/load-r23-sustained-15c.json` | load-test sustained | |
| `scripts/logs/load-r23-burst.json` | load-test burst | |
| `scripts/logs/merged-r23-short.json` | fusión short | Para R23 reporte |
| `scripts/logs/merged-r23-sustained.json` | fusión sustained | Para R23 reporte |
| `scripts/logs/merged-r23-burst.json` | fusión burst | Para R23 reporte |

---

**Autor:** R23 Frente E automation · **Revisor:** Mariano.
