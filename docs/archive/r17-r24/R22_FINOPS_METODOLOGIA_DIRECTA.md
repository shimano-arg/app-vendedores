# R22 FinOps — Metodologia de medicion DIRECTA (procesos separados)

**Version:** 1.0 (2026-12-02) · **Rama:** `r22/frente-e-finops-medicion-directa` · **Autor:** R22 Frente E automation.

## 0. Contexto y critica a R21

R22 §11 (Mariano) indica:

> "Las mediciones recientes de carga concurrente mezclan el generador de carga con los procesos bajo prueba, lo cual distorsiona el consumo real. Realizar la medicion segmentada en procesos separados (Hono, Next.js, Postgres). Al reconciliar costos utilizar los precios oficiales vigentes; evitar redondeos arbitrarios. Comparar region US vs São Paulo para Cloud Run con el mismo volumen. Preservar las frecuencias operativas confirmadas (SAP cada 5 min, auto-confirm cada 2 min)."

R21 `load-test-finops.mjs` corre en el mismo host que el Hono API + PG embebido + sampler de CPU/RAM. Las metricas de CPU/RSS reportadas en `R21_FINOPS_MEDICIONES_REALES.md` §2.2 son del **process client del load-test**, no del server bajo prueba. Esto distorsiona el ground truth:

- CPU% reportado mezcla CPU gastada en: (a) construir request + firmar JWT, (b) network loopback, (c) parsear response, (d) routing/handlers Hono, (e) planner/query PG. No se puede atribuir a Hono vs PG vs cliente.
- RSS 192 MB reportado es del process Node del load-test. El API host y PG corren en otros PIDs del mismo host y comparten memoria disponible (`freemem` system-wide esta contaminada).
- `/metrics` endpoint de Hono (si expusiera `process.memoryUsage()` + `v8.getHeapStatistics()`) NO fue consultado.

R22 rediseña la medicion para aislar cada proceso.

## 1. Arquitectura de medicion segmentada

```
+---------------------------+     HTTPS/local    +-----------------------------+
|  Maquina GENERADOR de     | =================> |   Maquina SUT (System       |
|  carga (CLIENTE)           |                    |   Under Test)                |
|                            |     Resultados     |                              |
|  - load-test-finops.mjs    | <================= |  Container A: Hono API       |
|  - Node 20                 |                    |    (apps/api, Node 20)       |
|  - Red separada            |                    |                              |
|  - Sin acceso a PIDs SUT   |                    |  Container B: Next.js SSR    |
|                            |                    |    (apps/web, Node 20)       |
|  Metricas que mide:        |                    |                              |
|   - throughput req/s       |                    |  Container C: Postgres 16    |
|   - p50/p95/p99 latency    |                    |    (packages/db target)      |
|   - error rate             |                    |                              |
|   - status codes dist      |                    |  Sampler X (fuera del SUT):  |
|                            |                    |    - docker stats --no-stream|
|                            |                    |    - pg_stat_activity        |
|                            |                    |    - pg_stat_statements      |
+---------------------------+                    +-----------------------------+
```

**Regla dura:** el generador de carga NUNCA corre en la misma maquina (ni container) que Hono/Next/PG. Si solo hay 1 host disponible, los 3 SUT van en contenedores Docker (aislamiento cgroups), y el generador va en el host o en una VM separada. **`docker stats` lee CGROUPS por container → consumo REAL por proceso**.

## 2. Setup paso a paso (Docker Compose, 1 host fisico)

### 2.1 Prerequisitos

- Docker Desktop >=24 instalado en el host SUT (Mariano confirmó Docker esta pendiente de instalacion en su equipo; staging actual usa PG embebido via `scripts/staging-local-launcher.mjs`).
- Node 20 LTS en la maquina generadora.
- Puertos libres: 8787 (API), 3000 (web), 5432 (PG).
- 8 GB RAM minimo, 4 cores.

### 2.2 Levantar los 3 procesos aislados

```bash
cd modern/
docker compose -f infra/docker/docker-compose.local.yml up -d
# Esperar healthcheck
docker compose -f infra/docker/docker-compose.local.yml ps
```

Al levantar, verificar que cada container tiene su propio PID + cgroup:

```bash
docker inspect shimano-postgres-local --format '{{.State.Pid}}'
docker inspect shimano-api-local --format '{{.State.Pid}}'
docker inspect shimano-web-local --format '{{.State.Pid}}'
```

### 2.3 Aplicar migraciones + seed sintetico (idempotente)

```bash
pnpm --filter @shimano/db run migrate
pnpm --filter @shimano/db exec tsx ../../scripts/staging-seed-synthetic.ts
```

### 2.4 Correr sampler por container (SIN mezclar con load-test)

**Ventana separada 1** — sampler cgroup via `docker stats`:

```bash
# Capture cada 5s, 240 iteraciones (20 min)
docker stats --no-stream --format \
  'ts={{.Container}},cpu={{.CPUPerc}},mem={{.MemUsage}},memperc={{.MemPerc}},netio={{.NetIO}},blockio={{.BlockIO}},pids={{.PIDs}}' \
  shimano-postgres-local shimano-api-local shimano-web-local
# Loop externo (bash) agregando timestamp:
for i in $(seq 1 240); do \
  date -u +"%FT%TZ"; \
  docker stats --no-stream --format \
    'c={{.Container}},cpu={{.CPUPerc}},mem={{.MemUsage}},memp={{.MemPerc}}' \
    shimano-postgres-local shimano-api-local shimano-web-local; \
  sleep 5; \
done > docker-stats-R22.log
```

**Ventana separada 2** — sampler PG interno via SQL:

```bash
# Cada 5s, 240 iteraciones. Dump a archivo.
for i in $(seq 1 240); do \
  date -u +"%FT%TZ"; \
  docker exec shimano-postgres-local psql -U postgres -d shimano_vendedores -c \
    "SELECT state, count(*) FROM pg_stat_activity WHERE datname='shimano_vendedores' GROUP BY state;"; \
  docker exec shimano-postgres-local psql -U postgres -d shimano_vendedores -c \
    "SELECT round(sum(total_exec_time)::numeric,2) AS total_ms, sum(calls) AS calls FROM pg_stat_statements;" 2>/dev/null || true; \
  sleep 5; \
done > pg-stats-R22.log
```

Nota: `pg_stat_statements` requiere extension:
```sql
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
```

Agregar `shared_preload_libraries = 'pg_stat_statements'` a `postgresql.conf` ANTES de levantar (modificar `docker-compose.local.yml` con un `command:` que pase `-c shared_preload_libraries=pg_stat_statements`).

### 2.5 Correr generador de carga (DESDE OTRA MAQUINA o host separado)

Idealmente desde otra laptop/VM. Si no, al menos **asegurar que el generador NO lee `process.memoryUsage()` ni `os.cpus()` del propio Node** (actualmente `load-test-finops.mjs` lo hace). En R22 ese sampling se DESHABILITA: las metricas del cliente son solo latency/throughput.

```bash
node modern/scripts/load-test-finops-r22.mjs \
  --concurrency=15 \
  --duration=600 \
  --base=http://<SUT-IP>:8787 \
  --out=load-test-r22-client.json
```

Donde `<SUT-IP>` es la IP de la maquina SUT (ej. `192.168.1.42`). NO loopback.

### 2.6 Despues de 10 min, bajar carga + cerrar samplers

```bash
# En maquina generadora: load-test termina solo al expirar duration.
# En SUT: Ctrl+C a los dos samplers.
# NO destruir containers (los datos quedan en volumen pgdata para reanalisis).
```

## 3. Metricas objetivo por proceso

### 3.1 Hono API (container `shimano-api-local`)

| Metrica | Fuente | Objetivo dimensionamiento |
|---|---|---|
| CPU % promedio bajo 15 users sostenidos | `docker stats` → `cpu` del container API | <40% → `1 vCPU` Cloud Run suficiente |
| CPU % peak (p99 de samples) | serie temporal 120 samples | <80% → no requiere min_instances>0 |
| Memoria RSS pico | `docker stats` → `mem` | <400 MB → 512 MB Cloud Run suficiente |
| Memoria RSS promedio | serie temporal | sizing baseline |
| p50/p95/p99 latency por endpoint | cliente (load-test json output) | SLO: p95 <500ms end-to-end desde BA (incluye TTFB prod) |
| Requests/s sostenido | cliente | 48-100 rps objetivo |
| Error rate | cliente (status>=500) | <0.5% |

### 3.2 Next.js SSR (container `shimano-web-local`)

| Metrica | Fuente | Objetivo |
|---|---|---|
| CPU % promedio con 50 req/min | `docker stats` del container web | <30% → `1 vCPU` suficiente |
| Memoria RSS pico | `docker stats` | <600 MB → `1 GiB` Cloud Run suficiente |
| p95 SSR latency | cliente apuntando a `/` | <800ms (sin CDN cache) |
| Cold start | reinicio container + request | <2s |

Mix para web: 100% GET `/` + `/pedidos` + `/planner` (3 rutas SSR tipicas). Si Next.js corre en modo static export, saltear este bloque.

### 3.3 Postgres 16 (container `shimano-postgres-local`)

| Metrica | Fuente | Objetivo |
|---|---|---|
| CPU % promedio DB | `docker stats` del container PG | <40% con 15 users → `db-g1-small` viable |
| Memoria RSS DB | `docker stats` | <1.5 GB → `db-g1-small` OK; >2 GB → upgrade |
| Conexiones activas pico | `pg_stat_activity count(*) state='active'` | <30 con pool 20 → OK |
| Query p95 (ms) | `pg_stat_statements mean_exec_time` top 10 | <50ms promedio |
| I/O rate | `docker stats` → `block I/O` | baseline |
| WAL rate | `pg_current_wal_lsn()` delta | para dimensionar PITR storage |

### 3.4 Generador de carga (cliente)

**NO se reporta como metrica de dimensionamiento.** Solo valida que la carga fue entregada con fidelidad:

- Target throughput (15 users × 100-500ms think time) → esperado 30-150 rps generados.
- Errores de red lado cliente (TCP reset, timeout) → separar de errores del server (status 5xx).

## 4. Analisis post-captura

### 4.1 Reduccion de series temporales

Script auxiliar `modern/scripts/finops-analyze-r22.mjs` (nuevo): lee `docker-stats-R22.log` + `pg-stats-R22.log` + `load-test-r22-client.json` y emite:

- CPU %: avg, p50, p95, p99, peak **por container**.
- Memory MB: avg, p95, peak **por container**.
- Latency: p50/p95/p99 por endpoint (del cliente).
- Attribution: `% CPU API` + `% CPU PG` + `% CPU web` → distribucion real de consumo.

### 4.2 Reconciliacion con Cloud Run billing model

Cloud Run factura:
- **vCPU-seconds**: solo cuando hay request en vuelo (CPU allocated during requests, mode default) o siempre (CPU always allocated).
- **GiB-seconds**: idem.
- **Request count**: $0.40/M despues de 2M gratis/mes.

Para pasar de `docker stats` → factura Cloud Run:
```
vCPU_seconds_mensuales = CPU_pct_promedio × vCPU_alocado × segundos_mes
  donde segundos_mes = (requests/s × avg_duration_s)
```

Con 48 req/s sostenidos × 20ms promedio = 0.96 req-s/s de CPU activa → 2.49 M vCPU-s/mes con 1 vCPU alocado.

## 5. Gaps que requieren ejecucion humana (Mariano)

1. **Docker Desktop**: no instalado en el entorno de este agente. Mariano debe correr `docker compose up -d` en su maquina.
2. **Dos maquinas fisicas** o 1 host + 1 VM: ideal para aislar generador vs SUT. Fallback aceptable: 1 host con generador en otro container Docker con `--network none` para la fase de medicion (aunque esto no evita contencion CPU host-wide).
3. **pg_stat_statements**: editar `docker-compose.local.yml` para pre-cargar la extension. Pendiente commit en R22.
4. **Firma JWT**: verificar que `API_JWT_SECRET` matchea con el deploy del Hono API; si no, 401 en todas las requests.
5. **PostgreSQL embedded vs container**: el scaffold actual usa `embedded-postgres` (packages/db). Para R22 la medicion real usa el container Postgres 16 standalone (no embedded).

## 6. Que NO hace esta metodologia

- No mide red publica cliente → us-central1 / sa-east1 (eso es TTFB, ya cubierto en R20).
- No mide cold-start Cloud Run real (eso requiere deploy, bloqueado F5 NO-GO R22 §13).
- No valida consumo exacto en produccion (solo proyeccion basada en staging + precios oficiales).
- No mide costo real Cloud SQL: estimamos basado en CPU/mem del container PG + precios oficiales por tier.

## 7. Checklist de ejecucion (para Mariano)

- [ ] Docker Desktop 24+ instalado.
- [ ] `docker-compose.local.yml` modificado con `shared_preload_libraries=pg_stat_statements`.
- [ ] `CREATE EXTENSION pg_stat_statements;` ejecutado en la DB.
- [ ] Generador de carga en host separado (VM o segunda laptop).
- [ ] Samplers corriendo en terminal del SUT (2 ventanas).
- [ ] Load-test iniciado; **esperar 600s** (10 min) para percentiles estables.
- [ ] Al terminar: 3 archivos (`docker-stats-R22.log`, `pg-stats-R22.log`, `load-test-r22-client.json`) presentes.
- [ ] Correr `node modern/scripts/finops-analyze-r22.mjs` → `finops-r22-analysis.json`.
- [ ] Comparar vs `R22_FINOPS_RECONCILIACION_v2.md` para ajustar tier Cloud SQL y Cloud Run.

## 8. Resumen (para no-ejecutores)

R22 separa **cliente** (genera carga, mide latency) de **servidor** (3 containers aislados, cada uno con sus metricas via cgroup + logs internos). Esto corrige el gap R21 §4.2 donde CPU/RSS reportados eran del cliente, no de Hono/PG. Metodologia **deja todo listo** pero requiere Docker + 2 ventanas de sampler + opcionalmente 2 maquinas. Si Mariano ejecuta el flujo, se obtiene el primer dataset genuinamente separado, apto para dimensionamiento Cloud Run / Cloud SQL con precision 4 decimales.

---

**Version:** 1.0 (2026-12-02) · **Rama:** `r22/frente-e-finops-medicion-directa` · **Autor:** R22 Frente E automation · **Review required by:** Mariano
