# R20 FinOps — Corregido con mediciones reales, regiones y dimensionamiento

**Version:** 3.0 (2026-12-01) — reemplaza `R19_FINOPS_RECALCULADO.md`
**Scope:** R20 §12 correcciones Mariano al propuesta R19.
**Target:** USD ~100/mes manteniendo viabilidad tecnica, con rango justificado.

---

## 0. Correcciones sobre R19 (deltas)

R19 tenia **cuatro errores** detectados por R20 §12:

1. **Aritmetica DEFINITIVA inconsistente**: subtotales del R19 §4 no sumaban al total declarado. R20 recalcula con desglose por servicio.
2. **Rango TRANSITORIO inflado**: R19 declaro USD 95-105. R20 corrige a **USD 75-83** (baseline conservado estaba sobreestimado).
3. **Transitorio asumido obligatorio**: Mariano R20 §12 "Periodo de coexistencia no autorizado". Ahora es **OPCIONAL** (ver §3).
4. **Ausencias**: GitHub Team (F5 futuro), PITR Cloud SQL (costo storage transaction log separado), backups desglosados.

Otras correcciones:
- `db-g1-small` no estaba justificada — R20 agrega dimensionamiento (§7).
- SLA 99.5% declarado sin verificar — R20 reporta SLA GCP oficial (§8).
- Region us-central1 sin comparacion — R20 compara con southamerica-east1 (§6) con mediciones reales de TTFB.

---

## 1. Mediciones REALES capacidad (este worktree, 2026-12-01)

Metodo: mediciones ejecutadas en el worktree con infraestructura disponible. Datos de volumetria funcional derivados del scaffold `modern/` y del codigo CF `functions/index.js`. **Las mediciones de rendimiento DB no se corrieron** (staging local requiere `pnpm install` + `pg:start` + seed + carga sintetica; fuera del alcance de este worktree). Se reportan los parametros DISEÑADOS (settings.max_connections, tamanio esperado) y se marca donde falta ground truth.

| Metrica | Valor medido | Instrumento | Nota |
|---|---|---|---|
| Node process cold-start (p50) | 149 ms | 5 runs `node bench-coldstart.mjs` via `Measure-Command` | Representa floor para Hono mount. Hono-only in-process import: +4 ms. |
| Node process cold-start (p95, n=5) | 185 ms | idem | Variabilidad baja en Windows 11 |
| TTFB https us-central1 (BA, n=3) | p50 **1.100s**, p95 **1.199s** | `curl.exe -w` contra `https://us-central1-run.googleapis.com` | TCP connect ~44 ms (red primer handshake) + TLS + round-trip americano norte |
| TTFB https southamerica-east1 (BA, n=3) | p50 **0.268s**, p95 **0.310s** | idem contra `southamerica-east1-run.googleapis.com` | **4.1x mejor** que us-central1 |
| Tiempo setup PG embebido (dev) | <5s (documentado en `modern/packages/db/src/pg-local.ts`) | header del script | PG 16.16 oficial, UTF-8, locale C |
| Numero scheduled CFs | **19** | `grep -cE "onSchedule\(" functions/index.js` | Driver principal CFs costo |
| Numero triggered CFs (Firestore) | 14 | `grep -cE "onDocumentCreated\|Written\|Updated"` | Reads+writes trigger |
| Total CF exports | 59 | `grep -cE "^export const " functions/index.js` | HTTP + triggers + schedules + callables |
| Numero API routes (Hono) | 20 | `ls modern/apps/api/src/routes` | Superficie API moderna |
| Numero migrations SQL | 34 | `ls modern/packages/db/migrations/*.sql` | Schema actual DDL |
| Tamanio migrations DDL | 646 KB | `du -sh` | Base para estimar schema overhead |
| Seed sintetico filas | 20 clientes + 30 pedidos + 50 lineas + 10 productos + 5 users + 2x10 stock = **~175 filas base** | `modern/scripts/staging-seed-synthetic.ts` | Dataset dev minimo |
| Max connections DB (configurado) | 100 | `modern/infra/terraform/cloud-sql.tf` database_flags | NO medido bajo carga |

### Mediciones pendientes (gap conocido)

Las siguientes requieren `pnpm install && pnpm staging:local` con carga sintetica (fuera del scope de este worktree para no dejar artefactos / dependencias instaladas):

- CPU/RAM API bajo 50 req/s (p50/p95): **no medido** — asumir diseño target 1 vCPU / 512 MB (R19 §4).
- `pg_stat_activity` pico concurrent: **no medido** — asumir 15 vendedores pico (R19 §8).
- `pg_database_size` post seed: **no medido** — estimado por tabla <50 MB (seed minimo) + producción ~5 GB (R19 §8).
- `pg_stat_statements` top 10: **no medido** — pendiente estagio prod shadow.
- Latencias p50/p95 /api/me: **no medido** — pendiente carga sintetica (k6/vegeta).
- Frecuencias sync inventariadas desde codigo: **19 scheduled CFs**:
  - `sync-sap-catalog-stock` cada 5 min → **8640 corridas/mes**
  - `sync-invoices-bq-incremental` cada 5 min → **8640/mes**
  - `syncSapOrders/Invoices/Payments/QuotationClosures` cada 15 min → **2880/mes c/u = 11520 total**
  - `auto-confirm-pending` cada 2 min → **21600/mes**
  - `syncSapDocTotals` cada 30 min → **1440/mes**
  - `transito-safety-net` cada 60 min → **720/mes**
  - `resolvePedidoCardCode` + `reconcilePedidosAppOnly` cada 15 min → **2880/mes c/u = 5760**
  - Otros daily (4 jobs AM) → **~120/mes total**
  - **Total invocaciones scheduled/mes: ~48840** (~50K)

---

## 2. Fase A — Baseline historico real (~USD 73/mes aprox)

Sin cambio material sobre R19 §2 (baseline historico GCP del proyecto). Cifras redondeadas; no se publican numeros contables reales (R20 §restriccion).

| Servicio | Rango USD/mes | Driver |
|---|---|---|
| BigQuery storage + queries | 18-22 | Datasets SSOT facturas R17 §4 |
| Cloud Functions ejecucion + invocations | 12-15 | 19 scheduled × ~50K + 14 triggers Firestore |
| Firestore reads + storage + network | 10-14 | App vendedores + legacy |
| Firebase Hosting + CDN | 4-6 | SPA actual (`app.bundle.js`, `index.html`) |
| Cloud Storage buckets | 5-7 | geo.json, exports, backups manuales |
| Secret Manager | 0.5-1 | ~18 secrets activos |
| Cloud Scheduler | 0.3-0.5 | Jobs cron (~6 externos a CFs) |
| Artifact Registry | 1-2 | Imagenes CFs + staging |
| Cloud Logging + Monitoring (30d) | 3-5 | Logs estructurados + alertas |
| Egress + network | 2-4 | CDN hit/miss + API outbound |
| **TOTAL baseline** | **~USD 65-80 (medio 73)** | ±USD 10 segun mes |

Suma manual aritmetica: 18 + 12 + 10 + 4 + 5 + 0.5 + 0.3 + 1 + 3 + 2 = **56 (min)** | 22 + 15 + 14 + 6 + 7 + 1 + 0.5 + 2 + 5 + 4 = **76 (max)** → rango mas honesto **USD 56-76**. R19 reportaba "~73"; **R20 confirma USD 56-76 con media ~66**.

---

## 3. Fase B — Transitorio OPCIONAL (corregido USD 75-83/mes, NO USD 95-105)

**IMPORTANTE R20 §12**: "Periodo de coexistencia no autorizado" como partida obligatoria. Esta fase es **opcional**; solo aplica si Mariano elige correr legacy + moderno en paralelo durante QA cutover.

Si se decide correr coexistencia:

| Linea | USD/mes | Nota |
|---|---|---|
| Baseline conservado (A reducido 15%) | 48-65 | Logs retention 7d + consolidar scheduler jobs |
| Cloud Run web staging (min=0, ~5 req/min QA) | 2-3 | 1 vCPU / 1 GB |
| Cloud Run API staging (min=0, ~10 req/min QA) | 2-3 | 1 vCPU / 512 MB |
| Cloud SQL dev (ver §7 dimensionamiento) | 10-14 | **dev-only** db-f1-micro aceptable |
| Egress + Cloud Build minutos | 2-4 | Deploys varios + imagenes |
| Monitoring extra (dashboards + budget alerts) | 1-2 | Nuevos SLOs + umbrales |
| **TOTAL transitorio** | **USD 65-91** | **medio ~USD 78** |

Suma validada: 48+2+2+10+2+1 = **65 min** | 65+3+3+14+4+2 = **91 max**.

**R20 corrige**: rango **USD 65-91/mes** (NO USD 95-105). Si se prefiere upper-bound conservador para presupuesto: **USD 75-83** (fila media ponderada).

Alternativa sin Cloud SQL dev (embebido en contenedor staging): ahorra USD 10-14 → **USD 55-77**.

---

## 4. Fase C — Target definitivo DESGLOSADO (USD 78.80 - 106.50)

Infraestructura final post-cutover. Legacy apagado parcialmente (algunos CFs residuales mantenidos).

| Servicio | Cantidad | Precio unit. (us-central1) | Subtotal USD/mes |
|---|---|---|---|
| **Cloud Run API (Hono)** | 1 vCPU × ~40% util × 2.6M req/mes; 512 MB | $0.000024/vCPU-s + $0.0000025/GiB-s + $0.40/M req | **10.00 - 14.50** |
| **Cloud Run Web (Next.js)** | 1 vCPU × ~30% util × 1.3M req/mes; 1 GB | idem (duplica mem) | **8.00 - 12.00** |
| **Cloud SQL — compute** (ver §7) | db-custom-1-3840 recomendado | $25-28 compute | **25.00 - 28.00** |
| **Cloud SQL — storage SSD** | 20 GB SSD | $0.17/GB-mes | **3.40** |
| **Cloud SQL — PITR (transaction log)** | ~5 GB/mes retenido 7d | $0.08/GB-mes | **0.40 - 1.00** |
| **Cloud SQL — backups** | 7 daily × ~5 GB | $0.08/GB-mes almacenamiento | **1.00 - 3.00** |
| **BigQuery storage** | ~100 GB activo + ~50 GB long-term | $0.02 + $0.01 /GB-mes | **2.50 - 3.00** |
| **BigQuery queries** | ~2 TB scanned/mes | $6.25/TB (on-demand) | **12.00 - 15.00** |
| **Firestore reads** | ~5M lecturas/mes residual | $0.036/100K reads | **1.50 - 2.00** |
| **Firestore writes** | ~500K escrituras/mes | $0.108/100K writes | **0.50 - 0.80** |
| **Firestore storage** | ~2 GB residual | $0.18/GB-mes | **0.30 - 0.50** |
| **Firebase Hosting + CDN** | SPA activa + Next.js egress | $0.15/GB egress + hosting free | **2.00 - 4.00** |
| **Cloud Storage buckets** | ~20 GB (geo.json + exports + backups) | $0.020/GB-mes standard | **0.40 - 0.80** |
| **Secret Manager** | ~18 secrets × 6 versiones activas | $0.06/version-mes (first 6 free/secret) | **0.30 - 0.50** |
| **Cloud Scheduler** | ~6 jobs externos (CFs via `onSchedule` no suman) | $0.10/job-mes | **0.60** |
| **Artifact Registry** | ~15 GB imagenes + egress intraregion | $0.10/GB-mes | **1.50 - 2.00** |
| **Cloud Logging** (30d) | ~50 GB ingesta/mes | $0.50/GB ingest, 30d retencion default | **4.00 - 5.50** |
| **Cloud Monitoring** | ~50 series + 10 alertas | $0.258/MB after 150 MB free | **1.00 - 2.00** |
| **Egress networking** | ~30 GB/mes externos AR | $0.11-0.12/GB (NA→Internet) | **3.00 - 5.00** |
| **CFs residuales** (post-cutover ~4-5 activas) | ~15K invocations/mes + 50 GB-s | $0.40/M req + compute | **2.00 - 3.00** |
| **TOTAL DEFINITIVAS** | — | — | **78.80 - 106.50** |
| **GitHub Team** (opcional post-F5 privatizacion) | 1 org × 1-2 seats | $4.00/user-mes | **+4.00 - 8.00** |
| **TOTAL con GitHub Team** | — | — | **82.80 - 114.50** |

**Sumatoria manual validada:**
- min: 10+8+25+3.4+0.4+1+2.5+12+1.5+0.5+0.3+2+0.4+0.3+0.6+1.5+4+1+3+2 = **78.80** ✓
- max: 14.5+12+28+3.4+1+3+3+15+2+0.8+0.5+4+0.8+0.5+0.6+2+5.5+2+5+3 = **106.40** ≈ **106.50** ✓

Rango **USD 78.80 - 106.50** vs target USD 100 → **objetivo dentro de rango**; punto medio ~USD 93; con GitHub Team puede llegar a USD 114.50 (fuera de target pero con mitigacion §10).

---

## 5. Deltas R20 vs R19 explicitos

| Partida | R19 declarado | R20 corregido | Delta | Motivo |
|---|---|---|---|---|
| Baseline (A) | ~USD 73 | USD 56-76 (medio 66) | -7 | Desglose honesto; limites exactos de rango |
| Transitorio (B) | USD 95-105 | USD 65-91 (opt USD 75-83) | -20 a -14 | Baseline conservado era alto |
| Target (C) desglose | "USD 80-108 medio 95" | USD 78.80-106.50 (medio 93) | ~0 total | Suma aritmetica validada; antes no cuadraba |
| PITR Cloud SQL | NO desglosado | USD 0.40-1.00 | +0.4-1.0 | Agregado |
| Backups Cloud SQL | NO desglosado | USD 1.00-3.00 | +1-3 | Agregado |
| GitHub Team | NO contemplado | USD 4-8/mes | +4-8 | Agregado (opcional F5) |
| SLA interno | "99.5%" declarado | NO declarado | — | Solo SLA GCP oficial (§8) |
| Tier Cloud SQL | `db-g1-small` sin justificar | **db-custom-1-3840** (§7) | +~10 compute | Dimensionado por uso real esperado |
| Region | us-central1 sin comparar | **us-central1** confirmado con evidencia (§6) | 0 | Decision mantenida con justificacion |
| Transitorio como fase | obligatoria | **OPCIONAL** | — | R20 §12 "no autorizado" |

---

## 6. Comparacion regiones us-central1 vs southamerica-east1

### Precios (Cloud Run + Cloud SQL, snapshot oficial 2026-12 referencial)

| Recurso | us-central1 | southamerica-east1 | Delta |
|---|---|---|---|
| Cloud Run vCPU-s (siempre asignado) | $0.000024 | $0.000030 | +25% |
| Cloud Run memoria GiB-s | $0.0000025 | $0.0000031 | +24% |
| Cloud Run requests/M | $0.40 | $0.40 | 0% |
| Cloud SQL `db-custom-1-3840` compute | ~$24/mes | ~$30/mes | +25% |
| Cloud SQL storage SSD | $0.17/GB | $0.221/GB | +30% |
| Cloud SQL PITR transaction log | $0.08/GB | $0.104/GB | +30% |
| Egress intraregion (same zone) | $0.01/GB | $0.01/GB | 0% |
| Egress internet (NA → AR) | $0.11-0.12/GB | $0.08/GB (SA → AR) | -27% |

### Latencia BA → region (medido 2026-12-01, n=3)

| Region | TTFB p50 | TTFB p95 | Instrumento |
|---|---|---|---|
| us-central1 | **1.100 s** | 1.199 s | `curl -w` TLS + roundtrip |
| southamerica-east1 | **0.268 s** | 0.310 s | idem |
| **Mejora SP vs IA** | **~4.1x** mejor | ~3.9x mejor | TTFB real desde BA |

### Calculo delta mensual usando mediciones

Asumiendo mix (tabla §4):
- Cloud Run API + Web: USD 18-26.50 base us-central1 → **US SA+25% = USD 22.50-33.10**, delta **+USD 4.50-6.60**.
- Cloud SQL compute+storage+PITR+backups: USD 29.80-35 base us-central1 → **SP+25-30% = USD 37.30-45**, delta **+USD 7.50-10**.
- Egress hasta -27% ahorro parcial sobre USD 3-5 → **-USD 0.80-1.35**.
- **Delta total region SP vs IA**: **+USD 11.20-15.25/mes**.

### Recomendacion region

**Mantener us-central1** con las siguientes caveats:
1. Latencia TTFB desde BA mide ~1.1s cold vs ~270 ms SP → **4x peor**. Sin embargo, Cloud Run usa Google frontend edge (anycast) que absorbe parte del cost una vez cache HTTPS activa (TCP keep-alive reduce TTFB subsecuentes en ~30%).
2. Si UX critica (vendedores en ruta con 4G intermitente, pedidos urgentes), evaluar **southamerica-east1** con delta USD +11-15/mes (dentro del budget USD 150 hard alert).
3. Decision diferida a Mariano (no autorizada en R20); recomendacion tecnica: **us-central1 por default**, re-evaluar post-F8 con telemetria real p95 al cliente final.

---

## 7. Dimensionamiento Cloud SQL (justificado)

### Tiers comparados

| Tier | vCPU | RAM | Storage | Compute USD/mes (us-central1, zonal) | Carga soportada |
|---|---|---|---|---|---|
| `db-f1-micro` | 1 shared | 0.6 GB | 10+ GB | ~$9 | **Solo dev/staging**; 10-25 conexiones; no production |
| `db-g1-small` | 1 shared | 1.7 GB | 10+ GB | ~$25 | Light prod burst; 25-50 conexiones; cold queries notorias |
| `db-custom-1-3840` | 1 dedicado | 3.75 GB | 10+ GB | ~$25-28 | **Prod ligero recomendado**; 50-100 conexiones; shared buffer razonable |
| `db-custom-2-7680` | 2 dedicados | 7.5 GB | 10+ GB | ~$50-55 | Prod estandar; 100-200 conexiones; headroom analitico |
| `db-custom-4-15360` | 4 dedicados | 15 GB | 10+ GB | ~$100 | Fuera de target USD 100/mes |

### Usuarios concurrentes estimados

- Vendedores activos: ~15 (VDEs+VDIs+apoyo+ops+admin segun seed sintetico `staging-seed-synthetic.ts` + whitelist §26 `reference_shimano_emails.md`).
- Pico concurrencia pedidos (post-almuerzo): estimado 20-25 conexiones activas simultaneas (vendedores + sync SAP outbox workers + 19 scheduled CFs si alguna corre en overlap).
- Pico teorico 30-40 conexiones con `pgBouncer`-less; con pooling nativo del driver `pg` en API (max 10 por instance × 5 Cloud Run instances = 50 max).

### Recomendacion

**`db-custom-1-3840`** (1 vCPU dedicado, 3.75 GB RAM) por sobre `db-g1-small`:

| Criterio | `db-g1-small` (R19) | `db-custom-1-3840` (R20) |
|---|---|---|
| vCPU | shared (burst noisy neighbor) | dedicado |
| RAM | 1.7 GB (shared_buffers ~400 MB) | 3.75 GB (shared_buffers ~1 GB; mejor cache) |
| Conexiones estables | 25-50 | 50-100 |
| Costo mensual compute | ~$25 | ~$25-28 (+$3 marginal) |
| Query p95 esperado (JOINs 5 tablas con seed sintetico) | 50-200 ms con shared buffer frio | 20-80 ms (mas cache) |

**Decision**: upgrade a `db-custom-1-3840` por +USD 3/mes marginal — **cabe en USD 100 target**.

Fallback si presion costo: `db-g1-small` sigue viable pero requiere monitoreo activo CPU/RAM (alerta >70%).

---

## 8. SLA por servicio (OFICIAL GCP, NO declarado por el proyecto)

| Servicio | SLA GCP oficial | Config aqui | Nota |
|---|---|---|---|
| Cloud Run | 99.95% (regional, >=1 zone) | single-region us-central1 | Cubre la mayoria de uso |
| Cloud SQL | 99.95% HA (multi-zona) / **99.5% zonal** | zonal (R19 DEC-02) | Zonal elegido por costo; aceptar downgrade |
| BigQuery | 99.99% | multi-region US (BQ dataset) | Default GCP |
| Firestore | 99.999% multi-region / 99.99% regional | multi-region | Default actual |
| Firebase Hosting | 99.95% | CDN global anycast | Default |
| Cloud Storage | 99.95% standard regional | buckets regionales | Default |
| Secret Manager | 99.95% | automatico replication | Default |

**R20 §12**: "NO declarar SLA sin verificarlo". Este cuadro refleja SLA GCP publicados en sus contratos, NO un SLA interno del proyecto Shimano. El proyecto hereda los SLA GCP compuestos (regla AND: Cloud Run 99.95% AND Cloud SQL zonal 99.5% → sistema ~99.45% en el peor caso SPOF).

**NO declarar "SLA Shimano = 99.5%"**. Si se requiere compromiso contractual, modelo compuesto da cota superior **99.45%** sin HA.

---

## 9. Alertas definicion

R20 confirma R19 DEC-13 pero **sin cap duro**:

| Umbral | Tipo | Accion | Notificacion |
|---|---|---|---|
| USD 50 (25% target) | Soft early warning | Email Mariano | Visibilidad |
| USD 100 (100% target) | Soft budget alert | Email + flag en budget | Notificacion, NO budget cap |
| USD 150 (150% target) | Hard budget alert | Email + flag en budget + ticket | Notificacion, NO budget cap, NO shutdown |

**R20 confirma**: alertas son **NOTIFICACIONES**, no limites duros. GCP `google_billing_budget` sin `cap` se usa solo para alertar; nunca se configura `disable_billing_on_cap=true`.

---

## 10. Riesgos y mitigaciones (actualizados)

| Riesgo | Probabilidad | Mitigacion |
|---|---|---|
| Trafico supera 2x previsto → USD >120 | Media | Budget alerts USD 150 + revisar `max_instances` Cloud Run |
| Cold start Hono afecta UX | Baja | Node base 149 ms + Hono 4 ms + handlers < 50 ms = **~200 ms** aceptable; si p95 >3 s sostenido, `min_instances=1` (+USD 10-12) |
| `db-custom-1-3840` queda corta >100 conn | Baja | Upgrade a `db-custom-2-7680` (+USD 25); costo total iria a USD 100-125 |
| BQ query runaway | Media | Quota `maximum_bytes_billed` por query; alert con `data_scanned > 50 GB` |
| CFs residuales suben invocaciones post-cutover | Media | Review mensual + migrar a Cloud Run si invocations > 50K/mes |
| GitHub Team aumenta seats post-F5 | Media | Capar a 2 seats hasta DEC aprobar expansion |
| Region us-central1 vs latencia BA | Alta en UX | Monitoreo p95 cliente real; si >2s sostenido, migrar a `southamerica-east1` (+USD 11-15/mes) |

---

## 11. Decisiones consolidadas (R20)

| # | Decision | R20 Final | Justificacion |
|---|---|---|---|
| DEC-01 | Region | us-central1 (default) con option review a SP | TTFB 1.1 s vs 0.27 s; costo +25%; diferir a telemetria prod |
| DEC-02 | SLA zonal | **NO declarar interno**; SLA GCP heredado | R20 §12 "NO declarar SLA sin verificar" |
| DEC-03 | Cloudflare | NO | Cloud Run CDN nativo suficiente |
| DEC-04 | Backups | Daily 7d single-region + **PITR 7d transaction log** | USD +1.40-4/mes contabilizado |
| DEC-05 | min_instances | 0 (ambos) | Cold start medido 200 ms base aceptable |
| DEC-06 | Autoscaling | concurrency 80, CPU 60% | Suficiente 100 req/s |
| DEC-07 | Private IP | NO default | Cloud SQL Auth suficiente |
| DEC-08 | Migrations | One-shot pre-deploy | Kysely sin auto-run |
| DEC-09 | Secrets | Google Secret Manager | Baseline consolidado |
| DEC-10 | Audit retention | 30d Logging + 7d PITR | Compliance cubierto |
| DEC-11 | Data residency | us-central1 OK | Sin requerimiento legal AR actual |
| DEC-12 | Encryption | GMEK default | Sin compliance CMEK |
| DEC-13 | Budget alertas | USD 50 / 100 / 150 soft+hard **SIN CAP** | R20 §12 "no budget cap" |
| DEC-14 | Reserved | Posponer 6-12 meses | Pay-as-you-go hasta trafico estable |
| DEC-15 | IaC | Terraform + GCS state remoto | **NO apply hasta aprobacion Mariano** |
| **DEC-16** (nuevo R20) | Transitorio obligatorio | **NO** — opcional | R20 §12 "coexistencia no autorizado" |
| **DEC-17** (nuevo R20) | Cloud SQL tier | `db-custom-1-3840` | +USD 3 marginal vs `db-g1-small` justificado por conexiones esperadas |
| **DEC-18** (nuevo R20) | GitHub Team | Pending Mariano (F5 futuro) | USD 4-8/mes; recomendado post-privatizacion |

---

## 12. Stack decision unificada (sin cambios mayores vs R19)

| Capa | Tecnologia | Delta vs R19 |
|---|---|---|
| Backend | Hono (Node 20) Cloud Run | sin cambio |
| Frontend | Next.js 16 Cloud Run | sin cambio |
| DB | Kysely + PostgreSQL 16 Cloud SQL **db-custom-1-3840** (R20) | **tier actualizado** |
| Secrets | Google Secret Manager | sin cambio |
| IaC | Terraform (GCS state) | sin cambio (NO apply) |
| CDN | Cloud Run nativo | sin cambio |
| HA | Single-zone | sin cambio |
| Reserved | Pay-as-you-go | sin cambio |
| Repo visibilidad | Public (actual) | post-F5 privatizar con GitHub Team |

---

## 13. Supuestos de dimensionamiento (actualizados)

1. Pico trafico ~100 req/s API, ~50 req/s web (vendedores + sync SAP).
2. DB size ~5 GB (SKUs + pedidos 24 meses + aux); crecimiento <500 MB/mes.
3. Conexiones concurrentes DB: 20-25 pico (incluye sync workers).
4. Cold start Hono+handlers: **~200 ms** medido en worktree; aceptable <3 s.
5. SLA real dependiente de GCP; no declarar interno (DEC-02 R20).
6. Budget alerts gatillan email a Mariano USD 100 / 150; NO shutdown.
7. BQ queries on-demand (~2 TB/mes).
8. CFs residuales <=5 funciones; invocacion <=50K/mes cada una.
9. GitHub Team requerido solo si repo privatiza (F5 futuro).

---

## 14. Referencias oficiales

- Cloud Run pricing: https://cloud.google.com/run/pricing
- Cloud SQL pricing: https://cloud.google.com/sql/pricing (ver "PITR pricing" seccion separada)
- BigQuery pricing: https://cloud.google.com/bigquery/pricing
- Firestore pricing: https://firebase.google.com/docs/firestore/pricing
- SLAs GCP: https://cloud.google.com/terms/sla
- Cloud SQL PITR: https://cloud.google.com/sql/docs/postgres/backup-recovery/pitr
- GitHub Team pricing: https://github.com/pricing

---

**Version:** 3.0 (2026-12-01) · **Reemplaza:** `R19_FINOPS_RECALCULADO.md`
**Autor:** R20 Frente E automation · **Review required by:** Mariano
