# R19 Frente F — FinOps informe ejecutivo

**Fecha:** 2026-12-01
**Autor:** R19 Frente F automation
**Reemplaza:** `R18_FINOPS_PROPUESTA_FINAL.md`

## Resumen (<500 palabras)

R18 propuso USD 551/mes como target, con baseline reportado USD 3-5/mes. Mariano rechazo ambos en R19 §13+§14: el baseline historico real GCP es **~USD 73/mes** (BQ + CFs + Firestore + Hosting + Storage + Secret Manager + Scheduler + Artifact Registry + Logs), y el target definitivo debe aterrizar en **USD ~100/mes ±10%**, conservando BQ (SSOT facturas R17 §4), CFs residuales, Firestore legacy y servicios auxiliares.

R19 reemplaza tambien: **Kysely** (no Drizzle), **sin Cloudflare**, **sin HA regional**, **sin CMEK**, **min_instances=0**, **sin reserved inicial**, **sin corte duro** de budget.

### Tabla A/B/C recalculada

| Fase | R18 (RECHAZADO) | R19 (recalculado) |
|------|-----------------|-------------------|
| A — Baseline historico | USD 3-5 | **USD 73** |
| B — Transitorio 3 meses | USD 162 | **USD 95-105** |
| C — Target definitivo | USD 551 | **USD ~100 (±10%)** |

**Fase A** (baseline): BQ 18-22, CFs 12-15, Firestore 10-14, Hosting 4-6, Storage 5-7, Logs 3-5, resto 5-9 = ~USD 73.

**Fase B** (3 meses coexistencia): baseline reducido ~USD 55 + Cloud Run staging dev ~USD 4-8 + Cloud SQL `db-f1-micro` ~USD 9-12 + egress/build/monitoring ~USD 5-8 = **USD 95-105**.

**Fase C** (target definitivo): Cloud Run web 8-12 + API 10-15 + Cloud SQL `db-g1-small` single-zone 25-30 + BQ conservado 15-18 + CFs residuales 6-8 + Firestore residual 5-7 + resto 11-16 = **USD ~95/mes promedio** (medio de rango USD 80-108).

### Decisiones DEC-01..15 (final, no "opciones")

| # | Decision final |
|---|----------------|
| DEC-01 | Region: **us-central1** |
| DEC-02 | SLA: **99.5% single-zone** (NO HA) |
| DEC-03 | Cloudflare: **NO** |
| DEC-04 | Backup DB: **single-region daily 7d** |
| DEC-05 | min_instances Cloud Run: **0** |
| DEC-06 | Autoscaling: **Cloud Run default (CPU 60%, concurrency 80)** |
| DEC-07 | Private IP: **NO default** (fase posterior opcional) |
| DEC-08 | Migrations: **one-shot por release** |
| DEC-09 | Secrets: **Google Secret Manager** (ya en uso) |
| DEC-10 | Audit retention: **30 dias** |
| DEC-11 | Data residency: **us-central1** OK |
| DEC-12 | Encryption: **GMEK default** (NO CMEK) |
| DEC-13 | Budget: **USD 100 soft + USD 150 hard**, SIN corte duro |
| DEC-14 | Reserved: **posponer 6 meses** |
| DEC-15 | IaC: **Terraform + GCS state remoto** |

### Stack unificado

- Backend: **Hono** (Node 20) en Cloud Run
- Frontend: **Next.js 16** en Cloud Run
- DB: **Kysely + PostgreSQL 16** (Cloud SQL `db-g1-small` single-zone)
- Secrets: Google Secret Manager
- IaC: Terraform (GCS state)

Rechazado: Drizzle, Cloudflare, HA regional, CMEK, reserved inicial, private IP default.

### Alternativa economica (opcional)

Fly.io / Railway (USD 20-40/mes) solo tiene sentido si se migra tambien BQ fuera de GCP (improbable por R17 §4 SSOT facturas). **GCP se mantiene como primaria.**

### Entregables en este PR

1. `R19_FINOPS_RECALCULADO.md` — documento completo (reemplaza R18).
2. `R19_FRENTE_F_FINOPS.md` — este informe <500 palabras.
3. Terraform snippets referenciales (NO apply):
   - `modern/infra/terraform/cloud-run-api.tf`
   - `modern/infra/terraform/cloud-run-web.tf`
   - `modern/infra/terraform/cloud-sql.tf`
   - `modern/infra/terraform/budget-alerts.tf`

### Restricciones respetadas

- Sin `terraform apply`.
- Sin contratar infra.
- Sin publicar numeros reales facturacion Shimano (solo totales redondeados).
- Sin forzar Private IP, HA default, Drizzle o Cloudflare Pro.

### Riesgos residuales

- Trafico 2x -> USD >120; budget alerts DEC-13 dan senal temprana.
- Cold start Next.js >8s sostenido -> DEC-05 revisible (+USD 10 min=1).
- BQ query runaway -> aplicar `maximum_bytes_billed` por query.
- Cloud SQL `db-g1-small` queda corta -> upgrade `db-custom-1-3840` (+USD 15).

### Pendiente aprobacion

- Mariano confirma DEC-01..15 y target USD ~100/mes.
- R19 Q1 2027 ejecucion Terraform + cutover staging + prod.
