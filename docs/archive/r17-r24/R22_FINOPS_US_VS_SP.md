# R22 FinOps — Comparacion regions us-central1 vs southamerica-east1

**Version:** 1.0 (2026-12-02) · **Rama:** `r22/frente-e-finops-medicion-directa` · **Autor:** R22 Frente E.
Complementa `R22_FINOPS_RECONCILIACION_v2.md` con el calculo exacto del delta de region.

## 0. Prompt R22 §11 explicito

> "Comparar region US vs São Paulo para Cloud Run con el mismo volumen."

R22 extiende la comparacion a **toda la pila GCP** (Cloud Run + Cloud SQL + Functions + Storage + Logging), no solo Cloud Run, porque region afecta todo el stack regional.

## 1. Volumen operativo identico (control)

Mismo workload que `R22_FINOPS_RECONCILIACION_v2.md` §1:

| Carga | Requests/mes |
|---|---|
| Hono API | 4.383.360 |
| Next.js Web | 2.191.680 |
| SAP sync CF (5 min) | 8.767 |
| Auto-confirm pedidos CF (2 min) | 21.917 |
| Residuales CF | ~12.000 |

## 2. Calculos paralelos (precision 4 decimales)

### 2.1 Cloud Run API

| Partida | us-central1 | southamerica-east1 | Delta USD/mes |
|---|---|---|---|
| vCPU-s (87.667,20 × precio) | 87.667,20 × $0.00002400 = **$2.1040** | 87.667,20 × $0.00003000 = **$2.6300** | +$0.5260 |
| GiB-s (43.833,60 × precio) | 43.833,60 × $0.00000250 = **$0.1096** | 43.833,60 × $0.00000310 = **$0.1359** | +$0.0263 |
| Requests (2.383.360 × $0.4/M) | **$0.9533** | **$0.9533** | 0 |
| **Subtotal API** | **$3.1669** | **$3.7192** | **+$0.5523** |

### 2.2 Cloud Run Web (SSR)

| Partida | us-central1 | southamerica-east1 | Delta |
|---|---|---|---|
| vCPU-s (175.334,40) | 175.334,40 × $0.00002400 = **$4.2080** | 175.334,40 × $0.00003000 = **$5.2600** | +$1.0520 |
| GiB-s (175.334,40) | 175.334,40 × $0.00000250 = **$0.4383** | 175.334,40 × $0.00000310 = **$0.5435** | +$0.1052 |
| Requests (2.191.680) | **$0.8767** | **$0.8767** | 0 |
| **Subtotal Web** | **$5.5230** | **$6.6802** | **+$1.1572** |

### 2.3 Cloud SQL `db-custom-1-3840`

| Partida | us-central1 | southamerica-east1 | Delta |
|---|---|---|---|
| Compute (730 h/mes) | $0.0411 × 730 = **$30.0030** | $0.0514 × 730 = **$37.5220** | +$7.5190 |
| Storage SSD 20 GB | 20 × $0.17 = **$3.4000** | 20 × $0.221 = **$4.4200** | +$1.0200 |
| PITR 7 GB | 7 × $0.08 = **$0.5600** | 7 × $0.104 = **$0.7280** | +$0.1680 |
| Backup daily 35 GB | 35 × $0.08 = **$2.8000** | 35 × $0.104 = **$3.6400** | +$0.8400 |
| Backup weekly 20 GB | 20 × $0.08 = **$1.6000** | 20 × $0.104 = **$2.0800** | +$0.4800 |
| **Subtotal Cloud SQL** | **$38.3630** | **$48.3900** | **+$10.0270** |

### 2.4 Cloud Functions (todas dentro de free tier)

| Partida | us-central1 | southamerica-east1 | Delta |
|---|---|---|---|
| Invocaciones (42.684 < 2M free) | **$0** | **$0** | 0 |
| GB-s (6.585,73 < 400K free) | **$0** | **$0** | 0 |
| GHz-s (25.725,60 < 200K free) | **$0** | **$0** | 0 |
| **Subtotal CF** | **$0.0000** | **$0.0000** | **$0** |

**Nota importante**: si por crecimiento las CFs salen del free tier, el precio en sa-east1 es 25% mayor (GHz-s $0.0000125 vs $0.0000100).

### 2.5 BigQuery (multi-region, sin region selection)

BigQuery se factura por location dataset. Default proyecto Shimano = `US` multi-region → **mismo precio en ambas regiones Cloud Run**. Si se moviera dataset a `southamerica-east1`, los precios suben ~30% y el egress BQ ↔ Cloud Run en sa-east1 se vuelve gratis (intra-region). Fuera de scope R22.

| Partida | us-central1 | southamerica-east1 | Delta |
|---|---|---|---|
| Storage activo 100 GB | **$2.0000** | **$2.0000** | 0 |
| Storage long-term 50 GB | **$0.5000** | **$0.5000** | 0 |
| Query 1 TB billable | **$6.2500** | **$6.2500** | 0 |
| **Subtotal BQ** | **$8.7500** | **$8.7500** | **0** |

### 2.6 Firestore (multi-region)

Firestore `nam5` (US multi-region) = default. Si se cambiara a regional `southamerica-east1`, los precios Firestore no varian (precios Firestore no dependen de region tanto como Cloud SQL). **Mismo subtotal.**

| Partida | us-central1 | southamerica-east1 | Delta |
|---|---|---|---|
| Firestore reads/writes/storage | **$1.7640** | **$1.7640** | **0** |

### 2.7 Infraestructura regional

| Partida | us-central1 | southamerica-east1 | Delta |
|---|---|---|---|
| Firebase Hosting egress (15 GB × $0.15) | **$2.2500** | **$2.2500** | 0 |
| Cloud Storage 20 GB | 20 × $0.02 = **$0.4000** | 20 × $0.026 = **$0.5200** | +$0.1200 |
| Secret Manager | **$0.7200** | **$0.7200** | 0 |
| Cloud Scheduler | **$0.3000** | **$0.3000** | 0 |
| Artifact Registry (15 GB) | **$1.5000** | **$1.5000** | 0 |
| Cloud Logging (10 GB billable) | **$5.0000** | **$5.0000** | 0 |
| Cloud Monitoring | **$0.0000** | **$0.0000** | 0 |
| Egress internet (30 GB a cliente AR) | 30 × $0.12 = **$3.6000** | 30 × $0.08 = **$2.4000** | **−$1.2000** |
| **Subtotal infra** | **$13.7700** | **$12.6900** | **−$1.0800** |

El egress sa-east1 → AR es mas barato porque es "intra-continente SA" (cross-region dentro de Sudamerica).

### 2.8 GitHub Team

Independiente de region (cargo GitHub, no GCP): **$8.0000/mes** en ambos escenarios.

## 3. Resultado consolidado

| Bloque | us-central1 | southamerica-east1 | Delta USD |
|---|---|---|---|
| Cloud Run API | 3.1669 | 3.7192 | +0.5523 |
| Cloud Run Web | 5.5230 | 6.6802 | +1.1572 |
| Cloud SQL | 38.3630 | 48.3900 | +10.0270 |
| Cloud Functions | 0.0000 | 0.0000 | 0.0000 |
| BigQuery | 8.7500 | 8.7500 | 0.0000 |
| Firestore | 1.7640 | 1.7640 | 0.0000 |
| Infra + obs | 13.7700 | 12.6900 | −1.0800 |
| **SUBTOTAL sin GitHub** | **$71.3369** | **$81.9934** | **+$10.6565** |
| GitHub Team 2 seats | 8.0000 | 8.0000 | 0.0000 |
| **TOTAL con GitHub** | **$79.3369** | **$89.9934** | **+$10.6565** |

### 3.1 Delta relativo

- **Sin GitHub Team:** +$10.6565 / mes = **+14.94%** sobre us-central1.
- **Con GitHub Team 2 seats:** +$10.6565 / mes = **+13.43%** sobre us-central1 (el GitHub es constante).
- **Delta anual:** +$127.88 / año.

### 3.2 Vs baseline USD 73.12

- us-central1 sin GitHub: **−$1.7831 / mes (−2.44%)** → por debajo del baseline.
- us-central1 con GitHub 2 seats: **+$6.2169 / mes (+8.50%)**.
- sa-east1 sin GitHub: **+$8.8734 / mes (+12.14%)**.
- sa-east1 con GitHub 2 seats: **+$16.8734 / mes (+23.07%)**.

### 3.3 Vs target USD 100 / mes (R21 §11)

- us-central1 con GitHub: $79.34 → **holgura $20.66** (dentro).
- sa-east1 con GitHub: $89.99 → **holgura $10.01** (dentro, pero ajustado).
- Si BQ queries crecen 2x o Logging excede: sa-east1 superaria $100 primero.

## 4. Latencia esperada (trade-off region)

Fuente: R20 §6 (TTFB regional n=3) + RTT tipico Argentina → GCP.

| Metrica | us-central1 (us-ia) | southamerica-east1 (BR) |
|---|---|---|
| RTT promedio desde BA (ms) | **150-200 ms** | **20-40 ms** |
| TTFB p50 (sin app) | 1.100 s | 0.268 s |
| TTFB p95 (sin app) | 1.199 s | 0.310 s |
| Latencia aplicacion (medido R21, loopback) | ~3-16 ms p50-p99 | esperado identico (misma logica) |
| **Latencia end-to-end p95 estimada desde BA** | **~1.3-1.5 s** | **~0.4-0.6 s** |

**Factor UX:** sa-east1 es aproximadamente **3× mas rapido** en end-to-end latency perceived by vendedor en ruta.

## 5. Recomendacion R22

**Mantener us-central1 como DEFAULT**, por 3 razones:

1. **Economia:** −$10.65/mes (−14.94%) implica **~$128/año** ahorrado — relevante dado el baseline historico USD 73.12.
2. **Continuidad Firebase/Firestore/BQ:** proyecto Shimano ya opera multi-region US; mover solo Cloud Run a sa-east1 no mejora latencia a Firestore/BQ (siguen multi-region US) y agrega complejidad de debugging cross-region.
3. **CFs residuales permanecen us-central1** (DEC-19 R21): si migraramos Cloud Run a sa-east1 pero no las CFs, aparece egress interregional (CF → Cloud SQL) que erosiona el beneficio de latencia.

**Habilitar sa-east1 SOLO si** (criterios objetivos a validar con telemetria prod):
- p95 cliente real BA sostenido > 2.0 s durante 2 semanas consecutivas, Y
- Reportes de vendedores en 4G/4G+ intermitente indican timeouts frecuentes, Y
- Mariano acepta el delta +$127.88/año como inversion UX.

Si se decide migrar:
- Cloud Run API + Web a sa-east1.
- Cloud SQL a sa-east1 (mandatorio: cross-region Cloud SQL → Cloud Run viola el SLA Cloud SQL y agrega latencia DB).
- CFs residuales **permanecen us-central1** (migrar funciones productivas esta bloqueado R22 §13 F5 NO-GO).
- Firestore / BigQuery **permanecen multi-region US** (datasets historicos; migrar es costoso y fuera de scope).
- Implica **egress interregional** entre CFs us-central1 y Cloud SQL sa-east1: ~10 GB/mes × $0.01 = **$0.1000/mes** adicional (marginal, ya incluido en R21).

## 6. Que no cambia entre regiones

- **Baseline historico USD 73.12** sigue siendo el ancla. No depende de region (es la factura real actual).
- **Frecuencias operativas** (SAP 5 min, auto-confirm 2 min) preservadas — no modificables por region.
- **Free tier GCP Functions**: 2M invocaciones + 400K GB-s + 200K GHz-s en ambos. Si el proyecto excede en una region, excede en ambas.
- **BigQuery multi-region US** es la configuracion default; cambiarla implica migrar dataset (costoso + bloqueado F5).
- **Firestore multi-region `nam5`** idem.
- **GitHub Team seats** idem.

## 7. Conclusion ejecutiva

| Criterio | us-central1 | sa-east1 | Ganador |
|---|---|---|---|
| Costo mensual total con GitHub | $79.34 | $89.99 | **us-central1** (−$10.66) |
| Latencia end-to-end p95 BA | ~1.4 s | ~0.5 s | **sa-east1** (−0.9 s) |
| Delta vs baseline USD 73.12 | +$6.22 | +$16.87 | **us-central1** |
| Objetivo USD 100/mes | holgura $20.66 | holgura $10.01 | **us-central1** |
| UX vendedores en ruta | subesperable | mejor | **sa-east1** |
| Deployment complexity | menor (status quo) | mayor (multi-region DB coord) | **us-central1** |

**R22 recomienda us-central1** hasta que haya telemetria de produccion real que justifique la inversion UX en sa-east1. R20 TTFB sin aplicacion no es suficiente ground truth (R21 §11). Tras cutover (F5 go-live futuro), configurar un dashboard p95 cliente con Real User Monitoring y re-evaluar en 90 dias.

---

**Version:** 1.0 (2026-12-02) · **Rama:** `r22/frente-e-finops-medicion-directa` · **Autor:** R22 Frente E automation · **Review required by:** Mariano
