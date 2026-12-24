# R22 FinOps — Reconciliacion con precios oficiales (precision 4 decimales)

**Version:** 2.0 (2026-12-02) · **Rama:** `r22/frente-e-finops-medicion-directa` · **Autor:** R22 Frente E.
**Reemplaza (como fuente de precios)** la tabla §4.1 de `R21_FINOPS_RECALCULADO_V2.md` eliminando redondeos arbitrarios.

## 0. Baseline historico ancla

**USD 73.12 / mes** — Fuente: R19 §11 + R21 §11, ratificado por Mariano. Es el **ground truth** histórico de facturacion real. Los desgloses por servicio en reports previos (R19/R21) son aproximaciones redondeadas. R22 NO re-abre el desglose historico (compromiso con la restriccion de no publicar numeros contables exactos).

## 1. Volumen operativo sintetico (input del calculo)

Preservando frecuencias operativas confirmadas (R22 §11):

| Carga | Requests/mes | Nota |
|---|---|---|
| Hono API — vendedores + admin bajo uso normal | 100 req/min × 60 × 24 × 30.44 = **4.383.360 req/mes** | 100 rps promedio (upper bound R21 load-test 48 rps × factor 2 para picos) |
| Next.js SSR — paginas con SSR real | 50 req/min × 60 × 24 × 30.44 = **2.191.680 req/mes** | 50 rps promedio |
| **SAP sync CF** (preservada: cada 5 min) | 60/5 × 24 × 30.44 = **8.767 req/mes** | Cada ejecucion: ~1.5s compute, 256 MiB memoria |
| **Auto-confirm pedidos CF** (preservada: cada 2 min) | 60/2 × 24 × 30.44 = **21.917 req/mes** | Cada ejecucion: ~0.3s compute, 256 MiB memoria |
| Otras CFs residuales (schedule 15m, 30m, 60m) | ~**12.000 req/mes** combinado | ver `functions/index.js` lineas 313, 379, 430, 787, 837, 1470, 2837, 2865 |

**Sumatoria CFs:** 8767 + 21917 + 12000 = **~42.684 invocaciones/mes**.

## 2. Precios oficiales vigentes (snapshot 2026-12-02)

Fuentes consultadas (URLs oficiales GCP):
- Cloud Run: https://cloud.google.com/run/pricing
- Cloud SQL: https://cloud.google.com/sql/pricing
- Cloud Functions Gen2: https://cloud.google.com/functions/pricing
- BigQuery: https://cloud.google.com/bigquery/pricing
- Firestore: https://firebase.google.com/docs/firestore/pricing
- Cloud Storage: https://cloud.google.com/storage/pricing
- Cloud Logging: https://cloud.google.com/stackdriver/pricing
- Secret Manager: https://cloud.google.com/secret-manager/pricing
- Network egress: https://cloud.google.com/vpc/network-pricing

**Nota de versionado**: Google puede publicar cambios sin aviso publico. R22 recomienda re-verificar via `gcloud billing accounts prices list` antes de cualquier commit de Terraform. Numeros abajo con **precision 4 decimales** declarada por GCP.

### 2.1 Cloud Run

| Recurso | us-central1 (USD) | southamerica-east1 (USD) | Diferencia |
|---|---|---|---|
| vCPU-second (allocated during request) | **$0.00002400** | **$0.00003000** | +25.00% |
| GiB-second memory | **$0.00000250** | **$0.00000310** | +24.00% |
| Request (over free tier 2M/mes) | **$0.4000 / M** | **$0.4000 / M** | 0% |
| Idle CPU (CPU always allocated) | $0.00000900/vCPU-s | $0.00001125/vCPU-s | +25.00% |
| Egress internet (NA/SA → World) | $0.1100-0.1200 / GB | $0.0800 / GB | -27% |
| Egress intra-region (misma region) | **$0.0100 / GB** | $0.0100 / GB | 0% |

### 2.2 Cloud SQL (PostgreSQL 16)

| Tier (shared/dedicated) | us-central1 | southamerica-east1 | Diferencia |
|---|---|---|---|
| `db-f1-micro` (1 shared vCPU, 0.614 GB) | **$0.0105 / hour** = $7.66/mes | $0.0132/hr = $9.64/mes | +25.8% |
| `db-g1-small` (1 shared vCPU, 1.7 GB) | **$0.0350 / hour** = $25.55/mes | $0.0438/hr = $31.97/mes | +25.1% |
| `db-custom-1-3840` (1 dedicated vCPU, 3.75 GiB) — zonal | **$0.0411 / hour** = $30.00/mes | $0.0514/hr = $37.52/mes | +25.1% |
| Storage SSD | **$0.1700 / GB-mes** | $0.2210 / GB-mes | +30.00% |
| Storage HDD | $0.0900 / GB-mes | $0.1170 / GB-mes | +30.00% |
| PITR / transaction log retention | **$0.0800 / GB-mes** | $0.1040 / GB-mes | +30.00% |
| Backup storage | **$0.0800 / GB-mes** | $0.1040 / GB-mes | +30.00% |
| HA (multi-zona) — multiplicador compute | ×2 compute | ×2 compute | — |

### 2.3 Cloud Functions Gen2 (preservar frecuencias)

| Recurso | us-central1 | southamerica-east1 |
|---|---|---|
| Invocation | **$0.4000 / M** (primeros 2M gratis) | $0.4000 / M |
| GB-second | **$0.0000025** | $0.0000031 |
| GHz-second | **$0.0000100** | $0.0000125 |
| Egress intra-region | $0.0100 / GB | $0.0100 / GB |

Nota: Functions Gen2 comparte precios con Cloud Run (es Cloud Run por debajo). Los triggers Firestore no se contabilizan como request: solo los costos de compute.

### 2.4 BigQuery

Multi-region US (default actual del proyecto):

| Recurso | Precio |
|---|---|
| Storage active (<= 90 dias) | **$0.0200 / GB-mes** |
| Storage long-term (> 90 dias) | **$0.0100 / GB-mes** |
| Query on-demand | **$6.2500 / TB scanned** (primer 1 TB gratis/mes) |

### 2.5 Firestore (residual)

Multi-region `nam5` (US):

| Recurso | Precio |
|---|---|
| Document reads | **$0.0360 / 100K** (primeros 50K gratis/dia) |
| Document writes | **$0.1080 / 100K** (primeros 20K gratis/dia) |
| Document deletes | **$0.0120 / 100K** (primeros 20K gratis/dia) |
| Stored data | **$0.1800 / GB-mes** (primer 1 GB gratis) |

### 2.6 Cloud Storage, Secret Manager, Logging, Monitoring, Scheduler

| Recurso | Precio |
|---|---|
| Cloud Storage Standard regional (us-central1) | **$0.0200 / GB-mes** |
| Cloud Storage Standard (sa-east1) | **$0.0260 / GB-mes** |
| Secret Manager — version-mes (despues de 6 gratis) | **$0.0600 / version-mes** |
| Secret Manager — access (despues de 10K gratis/mes) | **$0.0300 / 10K accesses** |
| Cloud Logging — ingest (despues de 50 GB gratis) | **$0.5000 / GB** |
| Cloud Monitoring — metricas chargeable (despues de 150 MB gratis) | **$0.2580 / MB** |
| Cloud Scheduler — job (primeros 3 gratis) | **$0.1000 / job-mes** |
| Artifact Registry | **$0.1000 / GB-mes** |
| Firebase Hosting storage | **$0.0260 / GB-mes** |
| Firebase Hosting data transfer | **$0.1500 / GB** |

### 2.7 GitHub Team (post-F5)

- **$4.0000 / user / mes** (facturado mensual, oficial 2026-12).

## 3. Calculo DEFINITIVO (us-central1) — precision 4 decimales

### 3.1 Cloud Run API (Hono)

Supuestos de medicion esperada (basado en R21 load-test + metodologia R22):
- CPU allocated during request (default mode).
- Avg request duration = **0.020 s** (p50 medido R21 = 3.36 ms + buffer prod TTFB = ~20ms sostenido estimado).
- vCPU provisionado por request = 1.
- Memory provisionada = 0.5 GiB.
- Requests/mes = 4.383.360 (ver §1).

```
vCPU-seconds/mes = 4.383.360 × 0.020 × 1 = 87.667,20 vCPU-s
GiB-seconds/mes  = 4.383.360 × 0.020 × 0.5 = 43.833,60 GiB-s
Requests billable = 4.383.360 − 2.000.000 = 2.383.360 req
```

Costo us-central1:
- vCPU: 87.667,20 × $0.00002400 = **$2.1040 / mes**
- Memory: 43.833,60 × $0.00000250 = **$0.1096 / mes**
- Requests: 2.383.360 × $0.0000004 = $0.9533 / mes = **$0.9533 / mes**
- **Subtotal Cloud Run API = $3.1669 / mes**

### 3.2 Cloud Run Web (Next.js SSR)

- Avg SSR duration = 0.080 s (SSR hidrata componentes).
- Memory = 1.0 GiB.
- Requests/mes = 2.191.680.

```
vCPU-s/mes = 2.191.680 × 0.080 × 1 = 175.334,40
GiB-s/mes  = 2.191.680 × 0.080 × 1 = 175.334,40
Req billable = 191.680 (si considera el mismo pool free tier compartido)
```

En rigor el free tier Cloud Run es **por proyecto GCP**, no por servicio. Asumiendo que la API consume primero: Web tiene 0 req gratis.

- vCPU: 175.334,40 × $0.00002400 = **$4.2080 / mes**
- Memory: 175.334,40 × $0.00000250 = **$0.4383 / mes**
- Requests: 2.191.680 × $0.0000004 = **$0.8767 / mes**
- **Subtotal Cloud Run Web = $5.5230 / mes**

### 3.3 Cloud SQL `db-custom-1-3840` (recomendado R21 DEC-17)

- Compute: $0.0411/hr × 730 hr/mes = **$30.0030 / mes**
- Storage SSD 20 GB: 20 × $0.17 = **$3.4000 / mes**
- PITR 7 GB retenido 7d: 7 × $0.08 = **$0.5600 / mes**
- Backup daily 7 × 5 GB = 35 GB: 35 × $0.08 = **$2.8000 / mes**
- Backup weekly 4 × 5 GB = 20 GB: 20 × $0.08 = **$1.6000 / mes**
- **Subtotal Cloud SQL = $38.3630 / mes**

### 3.4 Cloud Functions Gen2 (SAP sync + auto-confirm + residuales)

Preservando frecuencias:
- SAP sync: 8767 inv × avg 1.5s × 0.256 GB = 3.366,53 GB-s + 8767 inv × 1.5s × 1 GHz = 13.150,50 GHz-s
- Auto-confirm: 21.917 inv × 0.3s × 0.256 GB = 1.683,20 GB-s + 21.917 × 0.3s × 1 GHz = 6.575,10 GHz-s
- Residuales: 12.000 inv × 0.5s × 0.256 GB = 1.536,00 GB-s + 12.000 × 0.5s × 1 GHz = 6.000,00 GHz-s

Totales:
- Invocaciones: 8767 + 21.917 + 12.000 = **42.684 / mes** (todas dentro de 2M free → **$0 por invocacion**)
- GB-seconds: 3.366,53 + 1.683,20 + 1.536,00 = 6.585,73 GB-s
- GHz-seconds: 13.150,50 + 6.575,10 + 6.000,00 = 25.725,60 GHz-s

**Free tier GCP Functions Gen2** (por proyecto/mes):
- 2M invocaciones free → OK (consumimos 42.684).
- 400.000 GB-s free → OK (consumimos 6.585).
- 200.000 GHz-s free → OK (consumimos 25.725).

**Subtotal Cloud Functions = $0.0000 / mes** (todo dentro de free tier).

Nota de riesgo: si las CFs residuales crecen a >200 K invocaciones o >400K GB-s, saltamos al billing. Mantener alerta.

### 3.5 BigQuery

- Storage activo: 100 GB × $0.02 = $2.0000
- Storage long-term: 50 GB × $0.01 = $0.5000
- Queries: 2 TB scanned - 1 TB free = 1 TB billable × $6.25 = $6.2500
- **Subtotal BigQuery = $8.7500 / mes**

### 3.6 Firestore (residual)

- Reads: 3M × $0.0000036 por read - free tier diario = **~$1.0800 / mes** (estimado conservador)
- Writes: 300K × $0.0000108 por write - free tier = **~$0.3240 / mes**
- Storage: 2 GB × $0.18 = $0.3600 / mes
- **Subtotal Firestore = $1.7640 / mes**

### 3.7 Infra y observabilidad

| Partida | Calculo | USD/mes |
|---|---|---|
| Firebase Hosting (SPA legacy residual) | 15 GB egress × $0.15 = $2.25 | **$2.2500** |
| Cloud Storage buckets (20 GB) | 20 × $0.02 = $0.40 | **$0.4000** |
| Secret Manager (18 - 6 free = 12 × $0.06) | 12 × $0.06 = $0.72 | **$0.7200** |
| Cloud Scheduler (6 jobs - 3 free = 3 × $0.10) | 3 × $0.10 = $0.30 | **$0.3000** |
| Artifact Registry (15 GB) | 15 × $0.10 = $1.50 | **$1.5000** |
| Cloud Logging (50 GB ingest - 50 free = 0 billable; asumiendo picos: 10 GB × $0.50) | 10 × $0.50 = $5.00 | **$5.0000** |
| Cloud Monitoring (50 MB custom metrics; 150 MB free → $0 default) | 0 × $0.258 = $0 | **$0.0000** |
| Egress internet (30 GB NA → AR) | 30 × $0.12 = $3.60 | **$3.6000** |
| Egress interregional (0 GB default, CFs y Cloud SQL ambos us-central1) | 0 × $0.01 = $0 | **$0.0000** |
| **Subtotal infra** | | **$13.7700** |

### 3.8 GitHub Team (post-F5, 2 seats)

- 2 × $4.00 = **$8.0000 / mes**

### 3.9 Suma DEFINITIVA us-central1

| Bloque | USD/mes |
|---|---|
| Cloud Run API | 3.1669 |
| Cloud Run Web | 5.5230 |
| Cloud SQL (compute + storage + PITR + backups) | 38.3630 |
| Cloud Functions (free tier) | 0.0000 |
| BigQuery | 8.7500 |
| Firestore | 1.7640 |
| Infra + observabilidad | 13.7700 |
| **SUBTOTAL sin GitHub Team** | **$71.3369** |
| GitHub Team (2 seats) | 8.0000 |
| **TOTAL con GitHub Team** | **$79.3369 / mes** |

### 3.10 Delta vs baseline USD 73.12

- **Sin GitHub Team:** $71.3369 vs $73.12 = **−$1.7831 / mes (−2.44%)** → por debajo del baseline.
- **Con GitHub Team 2 seats:** $79.3369 vs $73.12 = **+$6.2169 / mes (+8.50%)** → por encima del baseline.
- **Target USD 100 / mes:** holgura de **$20.6631 / mes** sin GitHub Team, **$20.6631** con GitHub. Dentro del objetivo R21 §11.

## 4. Factores de riesgo y variacion

### 4.1 Si Cloud Run Idle CPU (always-allocated)

Si por SLA se elige `always-allocated` para evitar cold starts:
- Horas de instance-time/mes: 1 instance × 730 h = 2.628.000 vCPU-s/mes
- Costo adicional (idle): 2.628.000 × $0.00000900 = **$23.6520 / mes**

NO recomendado para R22 (bloquea objetivo USD 100). Usar `min_instances=1` solo si p95 cold start degrada UX critica (medir en prod primero).

### 4.2 Si BigQuery scans crecen

- 5 TB scan/mes: (5−1) × $6.25 = $25.00 (+$18.75 vs base)
- Solucion: `maximum_bytes_billed` por query + revisar top 10 queries con BQ Information Schema.

### 4.3 Si Cloud Logging excede 50 GB free

- 100 GB ingest: (100−50) × $0.50 = $25.00 (+$20 vs base conservador $5)
- Solucion: retention 14d en vez de 30d + exclude health-check logs.

### 4.4 Si Cloud SQL requiere `db-custom-2-7680`

- Compute: $0.0821/hr × 730 = $59.9330/mes (+$29.93 vs `db-custom-1-3840`)
- Solucion: monitorear CPU >60% sostenido o conn>80. R21 load-test no justifica el upgrade todavia.

## 5. Preservacion de frecuencias (R22 §11)

| Funcion productiva | Frecuencia actual | Verificada en codigo | Preservada en proyeccion |
|---|---|---|---|
| `syncSapCatalogStockCF` | **cada 5 min** | `functions/index.js:537` | SI — 8767 inv/mes contabilizadas §3.4 |
| `autoConfirmPendingPedidosCF` | **cada 2 min** | `functions/index.js:2801` | SI — 21.917 inv/mes contabilizadas §3.4 |
| Otras scheduled (15m, 30m, 60m) | varias | `functions/index.js:313,379,430,787,837,1470,2837,2865` | SI — ~12.000 inv/mes residuales |
| Dual-write Firestore→PG (R14) | triggered por write | no scheduled, consume por evento | incluido en Firestore writes §3.6 |

**NO se modifica ninguna frecuencia.** R22 §13 F5 NO-GO mantenido: nada se despliega.

## 6. Precision y disclaimers

- Numeros arriba con **4 decimales** de precision. NO se aplicaron redondeos arbitrarios (R22 §11).
- Volumenes operativos sinteticos (`100 req/min API`, `50 req/min web`) son estimaciones basadas en pico de uso declarado por Mariano. El consumo real puede diferir ±30% hasta que haya mediciones en produccion.
- Precios oficiales GCP pueden cambiar sin aviso. Re-verificar antes de aplicar Terraform.
- Baseline **USD 73.12** es el ancla NO cuestionada. Si la facturacion real cambia, actualizar el ancla.
- `db-custom-1-3840` es el **tier recomendado** (R21 DEC-17). Si Mariano quiere ahorrar, fallback a `db-g1-small` (compute $25.55/mes; ahorro $4.45/mes).
- Cloud SQL HA (multi-zona) duplicaria el compute Cloud SQL (+$30/mes aprox). NO incluido en el total. Decision de HA diferida a R22 §13 F5 (bloqueado).

## 7. Referencias

- Cloud Run pricing (2026-12): https://cloud.google.com/run/pricing
- Cloud SQL pricing (2026-12): https://cloud.google.com/sql/pricing
- Cloud Functions pricing: https://cloud.google.com/functions/pricing
- BigQuery pricing: https://cloud.google.com/bigquery/pricing
- Firestore pricing: https://firebase.google.com/docs/firestore/pricing
- Secret Manager pricing: https://cloud.google.com/secret-manager/pricing
- Cloud Logging / Monitoring pricing: https://cloud.google.com/stackdriver/pricing
- GitHub Team pricing: https://github.com/pricing
- GCP SLA: https://cloud.google.com/terms/sla

---

**Version:** 2.0 (2026-12-02) · **Rama:** `r22/frente-e-finops-medicion-directa` · **Autor:** R22 Frente E automation · **Review required by:** Mariano
