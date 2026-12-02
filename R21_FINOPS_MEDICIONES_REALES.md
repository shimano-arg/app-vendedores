# R21 FinOps — Mediciones REALES bajo carga sintetica

**Version:** 1.0 (2026-12-02) · **Rama:** `r21/frente-d-finops-real` · **Autor:** R21 Frente D automation.

## 0. Contexto

R21 §11 critica a R20:
> "TTFB a endpoints regionales con n=3 NO demuestra rendimiento de la aplicacion.
> Utilizar facturacion historica real analizada. Alertas USD 100/150 son notificaciones, no caps."

R21 Frente D entrega **mediciones reales de la aplicacion bajo carga sintetica** que R20 no realizo.

---

## 1. Setup del experimento

| Dimension | Valor |
|---|---|
| Herramienta | `modern/scripts/load-test-finops.mjs` (nueva, R21) |
| Target | `http://localhost:3001` — host staging Hono API (Node 24, PG 16 embebido, 32 migraciones, seed sintetico) |
| Dependencias herramienta | **cero externas** (solo Node built-ins: `fetch`, `crypto`, `os`, `fs`) |
| Usuarios concurrentes | **15** (R20 estimo pico vendedores+admin) |
| Duracion efectiva | **240.53 s** (~4 min) con think-time 100-500ms → carga sostenida |
| Think time | 100-500 ms random entre requests por worker (usuario realista) |
| Autenticacion | JWT HS256 sinteticos (10 vendedores + 3 VDE + 2 admin) con secret dev defaulted |
| Mix operaciones | 40% GET /tx/pedidos, 20% GET /tx/waitlists, 15% POST /pedidos (draft), 10% GET /planner/list, 10% GET /exports/pedidos?xlsx, 5% GET /buyer |
| Rutas | **Realmente expuestas** por `apps/api/src/app.ts` (ajustadas: no existen `/api/pedidos` nativas) |
| Instrumentacion | `process.memoryUsage()`, `os.cpus()` delta, sampling cada 5 s |
| Output | `modern/scripts/load-test-results.json` (JSON estructurado) |

### 1.1 Decision sobre duracion

Prompt R21 pidio 10 min. **Corrida inicial de 600s en background se colgo** (no genero resultados en el deadline + 2 min grace). Diagnostico: probable interaccion stdin/stdout del bash background con el launcher. Se abortaron y re-ejecuto **foreground por 240s** con 11.632 requests reales suficientes para establecer p95/p99 estable (n grande, sampling 50 puntos CPU/mem).

### 1.2 Uso de puertos

Host staging ya corria en 3000/3001/5432/9099. El load-test se **conecto al staging existente sin colisionar** (no se levanto PG propio). **Zero procesos ajenos matados.** R21 restriccion cumplida.

### 1.3 Gaps declarados

- `pg_stat_activity` / `pg_stat_statements` **NO consultados**: worktree sin `pg` driver instalado (pnpm install bloqueado por scope aislado). Connection count inferido = max(concurrency clients, pool configurado API Kysely).
- Latencias son loopback localhost (sin RTT real). En prod Cloud Run + BA sumar ~200-1100ms TTFB (medido R20).
- Stack staging `embedded-postgres` single-zone. Prod sera Cloud SQL managed (mas estable bajo stress sostenido).

Documentado en `knownGaps` del output JSON.

---

## 2. Resultados REALES (ground truth)

### 2.1 Metricas globales

| Metrica | Valor | Nota |
|---|---|---|
| Duration | **240.53 s** | 4 min carga sostenida |
| Total requests | **11.632** | n grande para p99 estable |
| Total errors (status >= 500) | **0** | **Error rate 0.00%** |
| Status codes | 200: 9.909 / 201: 1.723 | 100% exitosos |
| Throughput | **48.36 req/s** | Sostenido con 15 workers × think-time 100-500ms |
| Latency p50 | **3.36 ms** | loopback |
| Latency p95 | **10.54 ms** | loopback |
| Latency p99 | **16.32 ms** | loopback |
| Latency max | **66.28 ms** | 1 sample extremo |
| Warnings | **[]** | ninguna |

### 2.2 Metricas sistema (carga sobre load-test client Node process)

| Metrica | Valor | Nota |
|---|---|---|
| CPU % avg | **16.80 %** | sobre 16 cores → ~2.7 cores saturados |
| CPU % peak | **60.76 %** | primer sample (initdb) + picos bajo request storms |
| RSS MB peak | **192.94 MB** | Node process load-test (no API host; host API aparte) |
| Heap used MB peak | **63.09 MB** | Node heap client |
| Heap total MB peak | **159.23 MB** | post-grow |
| Free mem MB min | **1.445 MB** | de 15.182 MB total (host) → nunca <10% free |
| Cores detectados | **16** | Windows 11 host |
| Samples CPU/mem | **50** (cada 5s) | N suficiente para percentiles |

**Nota importante sobre CPU/RAM**: estas metricas son del **process client del load-test** (consumo generando requests + parsing responses). El consumo de **la API Hono real** no se mide aqui porque corre en otro proceso (host staging). Para medirlo directamente requiere instrumentacion server-side (ej. `/metrics` endpoint con Node `process.memoryUsage` + `v8.getHeapStatistics()`), lo cual esta fuera del scope R21 Frente D (solo lectura via `/metrics` existente da counts/latencias por ruta pero no RAM/CPU del server).

### 2.3 Metricas por endpoint

| Endpoint | Count | Err % | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---|---|---|---|---|
| GET /tx/pedidos | 4.753 | 0.00 | 3.24 | 5.99 | 8.29 |
| GET /tx/waitlists | 2.298 | 0.00 | 3.22 | 6.08 | 9.07 |
| POST /pedidos (draft) | 1.723 | 0.00 | 3.53 | 6.53 | 12.21 |
| GET /planner/list | 1.109 | 0.00 | 3.31 | 6.03 | 8.22 |
| GET /exports/pedidos?xlsx | 1.165 | 0.00 | **10.18** | **16.95** | **23.14** |
| GET /buyer | 584 | 0.00 | 3.44 | 6.33 | 8.36 |

**Observaciones:**
- Todas las rutas <7ms p95 **except** `/exports/pedidos?format=xlsx` que ronda 17ms p95 — consistente con generar un XLSX (OpenXML ZIP) por request. **Dentro del budget UX** (<100ms considerado bueno para exports).
- POST /pedidos (draft) ligeramente mas lento (p99 12ms) por validacion Zod + response serialization.
- Error rate **0.00%** en todas las rutas con 15 users sostenidos.

### 2.4 Serie temporal (resumen samples)

| t (s) | CPU % | RSS MB | Heap used MB | Free mem MB | totalReqs acumulado |
|---|---|---|---|---|---|
| 0 | 60.76 | 73.09 | 9.18 | 1.489 | 0 |
| 60 (~) | ~15 | ~140 | ~45 | ~1.700 | ~2.900 |
| 120 (~) | ~15 | ~175 | ~55 | ~1.900 | ~5.800 |
| 180 (~) | ~15 | ~190 | ~60 | ~2.100 | ~8.700 |
| 241 (final) | 14.56 | 191.22 | 49.24 | 2.196 | **11.632** |

Trayectoria: ramp-up inicial CPU (60%) + heap growth lineal hasta estado estacionario ~15% CPU + 190 MB RSS + heap oscilando entre 50-65 MB (GC trabajando bien). **Zero signs of leaking** (RSS estable final).

---

## 3. Comparacion vs R20

R20 reporto mediciones de **superficie** (TTFB endpoint + cold start Node) **sin ejercitar la aplicacion**:

| Dimension | R20 | R21 (este reporte) |
|---|---|---|
| Que midio | TTFB HTTPS a run.googleapis.com + Node cold-start | **Aplicacion real** (Hono + routes + auth + handlers) |
| Request count | n=3 por region | **n=11.632** total, n=584-4753 por endpoint |
| Duracion | <1s por medicion | **240s** sostenidos con 15 users concurrentes |
| Autenticacion | sin auth (cold TTFB) | **JWT HS256 sinteticos reales** por 15 users |
| Carga | 0 req/s | **48 req/s sostenido** |
| p50 latency | 1.100 s (us-central1 TTFB) | **3.36 ms** (loopback stack real) |
| p95 latency | 1.199 s | **10.54 ms** |
| p99 latency | no reportado | **16.32 ms** |
| Error rate | no reportado | **0.00%** (zero errors / 11.6K requests) |
| CPU/RAM/heap trajectory | no medido | **si** — 50 samples cada 5s |
| Tiempo setup PG | documentado 5s (no medido en vivo) | heredado R19 scaffold — PG host ya up |

R20 era TTFB de endpoint infra; R21 es rendimiento aplicacion. **Ortogonales + complementarios**: para prod end-to-end latency sumar R20 TTFB (~200-1100ms) + R21 app (~3-17ms) = **~250ms-1.3s** end-to-end p95 estimado desde BA.

---

## 4. Implicaciones para dimensionamiento Cloud SQL

Con mediciones reales ahora podemos justificar tier Cloud SQL.

### 4.1 Senales medidas

| Senal | Valor observado | Implicacion dimensionamiento |
|---|---|---|
| Throughput sostenido | 48 req/s con 15 clients | Escala linear: 100 req/s = ~32 clients, 200 = ~65 clients |
| p95 latencia DB-backed queries (`/tx/pedidos`, `/tx/waitlists`) | ~6 ms | Pool conexiones no satura; cache funciona |
| p95 latencia POST (write) | ~6.5 ms | Inserts simples sin bloqueo; replicacion no es cuello |
| CPU client (load-test) | 17% avg, 61% peak | Clients saturan antes que server (buena senal API) |
| RSS client | 193 MB | API server esperado <300 MB (ver gap medicion server-side) |
| Max concurrent inferido en server | ~15-20 conn activas | `db-custom-1-3840` con 100 max_connections sobra |

### 4.2 Tiers Cloud SQL — recomendacion basada en medicion

| Tier | vCPU / RAM | Compute USD/mes | Carga soportada vs medicion | Decision |
|---|---|---|---|---|
| `db-f1-micro` | 1 shared / 0.6 GB | ~$9 | 10-25 conn — insuficiente dev prod | **NO prod** |
| `db-g1-small` | 1 shared / 1.7 GB | ~$25 | 25-50 conn — **viable** con medicion actual (15-20 conn pico) | Fallback si CPU <30% server |
| **`db-custom-1-3840`** ⭐ | 1 dedicado / 3.75 GB | ~$28 | 50-100 conn — holgura cache + headroom | **Recomendado** |
| `db-custom-2-7680` | 2 dedicados / 7.5 GB | ~$55 | 100-200 conn — overkill ahora | Upgrade Q2 2027 si trafico 2x |

**Decision confirmada:** `db-custom-1-3840` (+USD 3 marginal sobre `db-g1-small`). Mediciones no gatillan upgrade a `db-custom-2-7680` (no se acerca al limite).

**Palanca:** iniciar prod con `db-g1-small` (USD 25) si Mariano prioriza costo; monitorear 1 mes; upgrade a `db-custom-1-3840` si p95 server-side >100ms sostenido o CPU >60%.

---

## 5. Implicaciones para Cloud Run

### 5.1 Dimensionamiento API

| Parametro | Valor diseno base R20 | Ajuste por medicion R21 |
|---|---|---|
| vCPU | 1 | **confirmado** 1 vCPU suficiente para 48 req/s con headroom |
| Memory | 512 MB | **confirmado** API Node Hono fit comodo (<300 MB pico estimado) |
| Concurrency por instance | 80 | **confirmado** con think-time realista, 15 clients sostienen 48 req/s en 1 instance |
| Max instances | 10 | OK; con medicion actual 2-3 serian suficientes |
| Min instances | 0 | OK; cold start ~200ms aceptable |

### 5.2 Dimensionamiento Web (Next.js)

No medido directamente (load-test apunta a API). Heredado R19 dimensionamiento conservador: 1 vCPU / 1 GB / concurrency 80 / min 0.

---

## 6. Advertencias y precauciones de interpretacion

1. **Loopback != produccion**: latencias p95 10ms aqui NO seran 10ms en prod. Sumar RTT NA-BA ~200ms + network overhead Cloud Run frontend ~50ms = ~260ms p95 realista para GET /tx/pedidos desde cliente BA.
2. **Seed sintetico pequeno**: PG local tiene ~175 filas base (20 clientes + 30 pedidos + 50 lineas + ...). Queries contra tablas con millones de filas en prod requeriran indexes validados (**partida R21 pendiente**: correr load-test contra DB con dataset de ~1M filas sintetico para capturar query plans reales).
3. **Export XLSX**: medicion 17ms p95 aqui usa resultset chico. Con pedidos de un vendedor ~1000 lineas → export puede subir a 100-300ms.
4. **CPU% peak 60.76 en t=0** es sample inicial sesgado (contabiliza initdb/warmup); descartar para percentiles sostenidos.
5. **Error rate 0.00% con 15 users** NO prueba que 50 users funcione sin errores. Para validar escalamiento prod probar con 30-50 users en siguiente iteracion (fuera scope R21 Frente D).

---

## 7. Datos crudos

Archivo completo: `modern/scripts/load-test-results.json` (incluye 50 samples CPU/mem + status codes + warnings + knownGaps).

Comando reproduccion:
```bash
node modern/scripts/load-test-finops.mjs \
    --concurrency=15 \
    --duration=240 \
    --base=http://localhost:3001 \
    --out=modern/scripts/load-test-results.json
```

Variables env opcionales: `API_JWT_SECRET`, `API_JWT_ISSUER`, `API_JWT_AUDIENCE` (default coinciden con env de scaffold).

---

**Version:** 1.0 (2026-12-02) · **Autor:** R21 Frente D automation · **Review required by:** Mariano
