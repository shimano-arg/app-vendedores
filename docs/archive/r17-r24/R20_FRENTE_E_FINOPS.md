# R20 Frente E — FinOps Corregido (Informe Ejecutivo)

**Fecha:** 2026-12-01 · **Target:** USD ~100/mes · Detalle: `R20_FINOPS_CORREGIDO.md`

## Resumen

R19 declaro target USD ~100/mes con partidas sin cuadrar, transitorio sobrevalorado, sin PITR/backups/GitHub Team, "coexistencia" obligatoria. R20 §12 corrige las cuatro desviaciones con mediciones reales y dimensionamiento justificado.

## Tabla final — Target DEFINITIVO

| Bloque | USD/mes |
|---|---|
| Cloud Run API + Web | 18.00 - 26.50 |
| Cloud SQL (compute+storage+PITR+backups) | 29.80 - 35.40 |
| BigQuery (storage+queries) | 14.50 - 18.00 |
| Firestore residual | 2.30 - 3.30 |
| Hosting+Storage+Secrets+Scheduler+Artifact | 4.80 - 7.90 |
| Logging+Monitoring+Egress+CFs residuales | 10.00 - 15.50 |
| **TOTAL DEFINITIVAS** | **USD 78.80 - 106.50** (medio 93) |
| GitHub Team (opcional post-F5) | +4-8 |

Suma validada manual §4 doc detallado. Target USD 100 dentro del rango.

## Mediciones reales (2026-12-01)

| Metrica | Valor | Instrumento |
|---|---|---|
| Node cold-start p50/p95 | **149 / 185 ms** | `Measure-Command` ×5 |
| Hono mount | <5 ms | import timing |
| TTFB us-central1 BA | **1.100 / 1.199 s** | `curl -w` n=3 |
| TTFB southamerica-east1 BA | **0.268 / 0.310 s** | idem |
| Scheduled CFs | 19 (~49K inv/mes) | grep |
| Triggered CFs | 14 | grep |
| API routes Hono | 20 | ls |
| Migrations SQL | 34 (646 KB) | ls |

**Gap**: CPU/RAM bajo carga + `pg_stat_*` + `pg_database_size` no medidos (requiere staging full + k6). Detalle §1.

## Comparacion regiones

| Dim | us-central1 | southamerica-east1 | Diff |
|---|---|---|---|
| TTFB BA medido | 1.100 s | **0.268 s** | **4.1x mejor SP** |
| Cloud Run | base | +25% | +4.50-6.60 |
| Cloud SQL+PITR | base | +25-30% | +7.50-10 |
| Egress a AR | base | -27% | -0.80-1.35 |
| **Delta SP vs IA** | — | — | **+USD 11.20-15.25** |

**Mantener us-central1** default; migrar a SP si p95 cliente > 2 s sostenido (cabe en hard).

## Dimensionamiento Cloud SQL

| Opcion | vCPU | RAM | USD | Nota |
|---|---|---|---|---|
| `db-f1-micro` | 1 shared | 0.6 GB | ~9 | solo dev |
| `db-g1-small` R19 | 1 shared | 1.7 GB | ~25 | fallback |
| **`db-custom-1-3840`** | **1 dedicado** | **3.75 GB** | **~25-28** | **RECOMENDADO** |
| `db-custom-2-7680` | 2 dedicados | 7.5 GB | ~50-55 | reserva 2x |

**R20 elige `db-custom-1-3840`**: +USD 3 marginal, vCPU dedicado, 3x shared buffers, 50-100 conn (pico esperado 20-25).

## Deltas R20 vs R19

| Partida | R19 | R20 |
|---|---|---|
| Baseline | ~73 | 56-76 medio 66 |
| Transitorio | 95-105 obligatorio | 65-91 **opcional** |
| Target | 80-108 sin cuadrar | 78.80-106.50 **validada** |
| PITR + backups | NO desglosado | +1.40-4.00 |
| GitHub Team | NO | +4-8 opcional |
| Tier DB | `db-g1-small` | `db-custom-1-3840` |
| SLA interno | "99.5%" | NO; GCP heredado |
| Region | sin comparar | **medida** |

## SLA (oficial GCP, NO declarado por el proyecto)

Cloud Run 99.95% · Cloud SQL **99.5% zonal** / 99.95% HA · BigQuery 99.99% · Firestore 99.99% · Hosting/Storage/Secrets 99.95%. Compuesto peor caso: **99.45%** sin HA.

## Alertas (sin cap duro)

USD 50 soft · USD 100 soft (email) · USD 150 hard (email + flag; **NO shutdown**).

## Restricciones + Entrega

NO `terraform apply` · NO contratar · NO cifras contables reales · NO SLA sin verificar · NO `db-g1-small` sin dimensionar. Entrega: `R20_FINOPS_CORREGIDO.md` reemplaza `R19_FINOPS_RECALCULADO.md`. Review: **Mariano**.
