# R19 FinOps — Recalculo definitivo (target USD ~100/mes)

**Version:** 2.0 (2026-12-01) — reemplaza `R18_FINOPS_PROPUESTA_FINAL.md`
**Scope:** R19 §13+§14 correcciones Mariano al propuesta R18.
**Decision final:** Cloud Run (web+API) + Cloud SQL single-zone + servicios conservados; target **USD ~100/mes**.

---

## 0. Correcciones sobre R18

R18 tenia **tres errores estructurales** detectados por Mariano:

1. **Baseline subestimado**: R18 reportaba USD 3-5/mes como actual. La factura historica GCP del proyecto Shimano es **~USD 73/mes** (BQ datasets + CFs + Firestore + Hosting + Storage + Secret Manager + Scheduler + Artifact Registry + Logs).
2. **Target sobre-dimensionado**: R18 proponia USD 551/mes (HA regional + backup multiregion + Cloudflare Pro). Rechazado — target es **USD ~100/mes**.
3. **Omision de servicios conservados**: R18 asumio apagar todo. R19 **mantiene** BQ (SSOT facturas R17 §4), CFs residuales (sync SAP + auto-confirm + notifs), Firestore (legacy coexistencia + flags), Secret Manager, Scheduler, Artifact Registry.

Otras decisiones sobreescritas: Kysely (no Drizzle), sin Cloudflare, sin HA, sin CMEK, min_instances=0, sin reserved inicial.

---

## 1. Tabla comparativa R18 vs R19

| Fase | R18 (RECHAZADO) | R19 (recalculado) | Delta |
|------|-----------------|-------------------|-------|
| A — Baseline historico | USD 3-5 | **USD 73** | +USD 68-70 |
| B — Transitorio 3 meses | USD 162 | **USD 95-105** | -USD 57-67 |
| C — Target definitivo | USD 551 | **USD ~100 (±10%)** | -USD 451 |

El gap A entre R18 (3-5) y R19 (73) proviene de contar BQ storage+queries, CFs activos, Firestore lecturas, logs y servicios auxiliares que R18 marco como "free tier".

---

## 2. Fase A — Baseline historico real (~USD 73/mes)

Desglose aproximado basado en facturacion GCP historica (cifras redondeadas, sin publicar numeros contables reales). Region `us-central1` + algunos buckets multiregion legacy.

| Servicio | Rango USD/mes | Driver principal |
|----------|---------------|------------------|
| BigQuery storage + queries | 18-22 | Datasets SSOT facturas R17 §4, query on-demand analitico |
| Cloud Functions (ejecucion + invocations) | 12-15 | syncSapOrders, syncSapInvoices, auto-confirm, notifs WA, pipelines |
| Firestore (reads + storage + network) | 10-14 | App vendedores prod + legacy coexistencia |
| Firebase Hosting + CDN | 4-6 | SPA actual (app.bundle.js, index.html, assets) |
| Cloud Storage buckets | 5-7 | geo.json, exports, backups manuales, imagenes |
| Secret Manager | 0.5-1 | 15-20 secrets activos |
| Cloud Scheduler | 0.3-0.5 | ~6 jobs cron |
| Artifact Registry | 1-2 | Imagenes de funciones + staging CRs |
| Cloud Logging + Monitoring | 3-5 | Retencion 30d, alertas basicas |
| Egress misc + network | 2-4 | CDN hit miss, API callouts |
| **Total baseline** | **~USD 73/mes** | ±USD 10 segun mes |

**Fuente:** R19 §13 (Mariano, facturacion historica GCP). Linkado a `R18_FRENTE_F_G8_STATUS.md` para contexto.

Precios de referencia oficial:
- Cloud Run: https://cloud.google.com/run/pricing
- Cloud SQL: https://cloud.google.com/sql/pricing
- BigQuery: https://cloud.google.com/bigquery/pricing
- Firestore: https://firebase.google.com/docs/firestore/pricing
- Cloud Functions 2nd gen: https://cloud.google.com/functions/pricing
- Secret Manager: https://cloud.google.com/secret-manager/pricing

---

## 3. Fase B — Transitorio 3 meses (USD ~95-105/mes)

Durante los 3 meses de coexistencia legacy + moderno (Cloud Run staging dev-mode + DB dev + servicios actuales corriendo en paralelo pero con trafico cero/minimo):

| Linea | USD/mes | Notas |
|-------|---------|-------|
| Baseline conservado (A) | ~55 | BQ + CFs + Firestore + Hosting + Storage + Secret Manager + Scheduler + Artifact Registry + Logs. Se baja ~USD 18 al reducir retencion logs + consolidar jobs. |
| Cloud Run web staging (min=0) | 2-4 | CPU 1 vCPU / 1 GB, ~5 req/min durante QA |
| Cloud Run API staging (min=0) | 2-4 | CPU 1 vCPU / 512 MB, ~10 req/min durante QA |
| Cloud SQL dev (`db-f1-micro`) | 9-12 | Single-zone, 10 GB SSD, backups daily 7d |
| Egress + build minutos CB | 3-5 | Deploys varios, imagenes a Artifact Registry |
| Monitoring extra (nuevos dashboards) | 2-3 | Alertas budget + latencia |
| **Total transitorio** | **~USD 95-105/mes** | |

**Nota:** Si `db-f1-micro` se queda corta en pruebas de carga, usar Postgres embebido en contenedor staging (modern/apps/api) y saltearse Cloud SQL dev — baja ~USD 10.

---

## 4. Fase C — Target definitivo (USD ~100/mes ±10%)

Infraestructura final post-cutover modernizacion completa. Legacy apagado (CFs no residuales, hosting antiguo, SPA retirada), modernidad plena.

| Servicio | USD/mes | Config | Driver |
|----------|---------|--------|--------|
| Cloud Run web (Next.js) | 8-12 | 1 vCPU / 1 GB, min=0, max=10, concurrency 80 | Pico ~50 req/s vendedores |
| Cloud Run API (Hono) | 10-15 | 1 vCPU / 512 MB, min=0, max=15, concurrency 80 | Pico ~100 req/s pedidos+stock |
| Cloud SQL (`db-g1-small`) | 25-30 | 1.7 GB RAM / 1 vCPU share, single-zone, 20 GB SSD, backup daily 7d | SKUs + pedidos + aux (~5 GB) |
| BigQuery conservado (R17 §4) | 15-18 | Datasets SSOT facturas + analitico, queries on-demand | Reporting + pipelines R17 |
| CFs residuales | 6-8 | syncSapOrders, syncSapInvoices, auto-confirm pending, notifs WA | 4-5 funciones activas |
| Firestore (resto legacy + flags) | 5-7 | Reduccion ~50% vs baseline post-migracion | Flags + colecciones no migradas |
| Secret Manager | 0.5-1 | 15-20 secrets | |
| Cloud Scheduler | 0.3-0.5 | ~6 jobs | |
| Artifact Registry | 1-2 | Imagenes Cloud Run + CFs | |
| Cloud Logging (30d) | 3-5 | Logs estructurados web+API+CFs | |
| Monitoring + alertas | 2-3 | Dashboards + 4 budget alerts | |
| Egress + network | 3-5 | CDN miss + API outbound | |
| **Total target** | **~USD 80-108/mes** | **medio USD ~95/mes** | Dentro de ±10% del target USD 100 |

**Nota:** Si el trafico sube 2x por nuevos usuarios en 2027, Cloud Run + Cloud SQL escalan pero el presupuesto podria ir a USD 110-130. Budget alerts a USD 100 soft y USD 150 hard dan senal temprana (ver DEC-13).

---

## 5. Alternativa economica (opcional)

Si target USD 100 queda muy ajustado o el equipo quiere Simplicidad operativa mayor:

| Alternativa | USD/mes | Trade-off |
|-------------|---------|-----------|
| **Fly.io** (web + API + Postgres managed) | 20-40 | Menos ecosistema GCP, migrar BQ+CFs+Firestore igual queda en GCP → no se gana tanto. Solo tiene sentido si se abandona BQ. |
| **Railway** (web + API + Postgres) | 20-35 | Similar a Fly.io. Mejor DX, menor ops. |
| **GCP (opcion primaria)** | ~100 | Ecosistema unico, BQ integrado, Secret Manager, Scheduler, Artifact Registry, IAM nativo. Recomendado. |

**Recomendacion:** mantener GCP como primaria. Fly.io/Railway solo si target cae a USD 50 absoluto o si se migra tambien el stack de datos (improbable por R17 §4 SSOT facturas BQ).

---

## 6. Decisiones consolidadas DEC-01..15 (FINAL)

| # | Decision | Final | Justificacion |
|---|----------|-------|---------------|
| DEC-01 | Region | **us-central1** | Precios + ecosistema; latencia aceptable p95 ~120 ms a BA |
| DEC-02 | SLA | **99.5% single-zone** (no HA) | HA duplica DB costo (~USD +25); 99.5% cubre uso comercial |
| DEC-03 | Cloudflare | **NO** (sin Pro, sin paid) | GCP ya provee TLS + CDN Cloud Run nativo |
| DEC-04 | Backup DB | **Single-region daily 7d** | PITR activo; sin multiregion (ahorra ~USD 10) |
| DEC-05 | min_instances Cloud Run | **0** (ambos servicios) | Cold start Hono ~2s + Next.js ~5s aceptable |
| DEC-06 | Autoscaling | **Cloud Run default: CPU 60%, concurrency 80** | Suficiente para ~100 req/s pico |
| DEC-07 | Private IP | **NO default** (puede evaluar fase posterior) | Cloud SQL Auth + IAM suficiente; private IP suma ~USD 30-50 Service Connection |
| DEC-08 | Migrations | **One-shot por release** (manual pre-deploy) | Kysely migration runner en release; sin auto-run para safety |
| DEC-09 | Secrets | **Google Secret Manager** (ya en uso) | Continuar bastante consolidado baseline |
| DEC-10 | Audit retention | **30 dias** | Default GCP; sin compliance extra que lo requiera |
| DEC-11 | Data residency | **us-central1 OK**; consultar Mariano si AR-only se vuelve critico | Sin requerimiento legal argentino actual |
| DEC-12 | Encryption | **GMEK default** (NO CMEK) | Sin compliance que exija CMEK; evita KMS overhead |
| DEC-13 | Budget | **Alerta soft USD 100 + hard USD 150** (sin corte duro) | Visibilidad, no auto-shutdown (DEC-13 rechaza cap duro) |
| DEC-14 | Reserved | **Posponer 6 meses** (pay-as-you-go inicial) | Reservar 1y commit solo con trafico estable |
| DEC-15 | IaC | **Terraform** + **GCS bucket remoto** (state) | `modern/infra/terraform/` scaffold ya existe |

---

## 7. Stack decision unificada

| Capa | Tecnologia | Notas |
|------|------------|-------|
| Backend | Hono (Node 20) en Cloud Run | `modern/apps/api/` |
| Frontend | Next.js 16 en Cloud Run | `modern/apps/web/` |
| DB | **Kysely** + PostgreSQL 16 (Cloud SQL single-zone) | **NO Drizzle** |
| Secrets | Google Secret Manager | DEC-09 |
| Infra as Code | Terraform (GCS state) | DEC-15 |
| CDN | Cloud Run nativo | **NO Cloudflare** (DEC-03) |
| HA | Single-zone | **NO regional HA** (DEC-02) |
| Reserved | Pay-as-you-go | **NO reserved inicial** (DEC-14) |

---

## 8. Supuestos de dimensionamiento

1. Pico trafico ~100 req/s API, ~50 req/s web (vendedores + sync SAP).
2. DB size ~5 GB (SKUs + pedidos 24 meses + aux); crecimiento <500 MB/mes.
3. Cold start aceptado <10s Next.js / <3s Hono (DEC-05).
4. SLA interno 99.5% suficiente (p95 <500 ms, error rate <0.5%).
5. Budget alerts gatillan email a Mariano cuando se llega a USD 100 / 150.
6. BQ queries on-demand (no reservadas) con pattern actual (~USD 15-18/mes).
7. CFs residuales <=5 funciones; invocacion <=50K/mes cada una.

---

## 9. Terraform snippets referenciales

Snippets agregados a `modern/infra/terraform/`:

- `cloud-run-api.tf` — Cloud Run API Hono min=0, concurrency=80, CPU 1/512 MB
- `cloud-run-web.tf` — Cloud Run Next.js min=0, concurrency=80, CPU 1/1 GB
- `cloud-sql.tf` — Cloud SQL `db-g1-small` single-zone, backup daily 7d
- `budget-alerts.tf` — Budget USD 100 soft + 150 hard (sin cap)

**IMPORTANTE:** Snippets NO se aplican. Solo referencia arquitectonica previa a aprobacion R19 §13.

---

## 10. Riesgos y mitigaciones

| Riesgo | Mitigacion |
|--------|------------|
| Trafico supera 2x previsto -> USD >120 | Budget alerts DEC-13 + revisar max instances |
| Cold start Next.js afecta UX | Si p95 >8s sostenido, DEC-05 revisible a min=1 (+USD 10) |
| Cloud SQL `db-g1-small` queda corta | Upgrade a `db-custom-1-3840` (+USD 15) |
| BQ query runaway | Quota `maximum_bytes_billed` por query |
| CFs residuales suben invocaciones | Review mensual + migrar a Cloud Run si pasa >50K invocations |

---

## 11. Timeline de ejecucion (R19 Q1 2027)

```
Semana 1: Approval DEC-01..15 (Mariano confirma este doc)
Semana 2: Terraform apply + cutover plan + cutover dry-run staging
Semana 3: Cloud SQL prod + migraciones Kysely + backfill
Semana 4: Cutover prod (web+API), rollback plan activo, budget alerts ON
Mes 2-3: Baseline convergir a USD ~100/mes (fase C), apagar legacy CFs
```

---

**Version:** 2.0 (2026-12-01)
**Reemplaza:** `R18_FINOPS_PROPUESTA_FINAL.md`
**Autor:** R19 Frente F automation
**Review required by:** Mariano (approval final)
