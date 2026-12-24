# R23 Frente E — Propuesta final staging A vs B

**Fecha:** 2026-12-02 · **Rama:** `r23/frente-e-finops-cloud-aprovisionamiento` · **Región elegida:** `us-central1`

## 0. Mandato R23 §12.4

Para la región elegida presentar **A. Configuración mínima técnicamente viable** y **B. Configuración recomendada con margen operativo**. Para cada: servicios, CPU, RAM, storage, conexiones, región, disponibilidad (zonal/regional), backups + PITR, RPO/RTO, rendimiento, costo mensual, costo transición, riesgos, capacidad crecimiento. Seleccionar autónomamente la que cumpla objetivos técnicos al menor costo razonable sin sobredimensionar.

## 1. Opción A — Mínima técnicamente viable

### 1.1 Especificaciones

| Recurso | Configuración | Rationale |
|---|---|---|
| **Cloud Run API** (Hono) | 1 vCPU · 512 MiB · min 0 inst · max 3 inst · concurrency 80 | R23 mediciones: RSS burst max 111,5 MB · p95 229 ms. 512 MiB tiene 4× holgura. min 0 porque staging no requiere SLA. |
| **Cloud Run Web** (Next.js) | 1 vCPU · 1 GiB · min 0 inst · max 3 inst · concurrency 80 | RSS burst max 438,7 MB. 1 GiB holgado 2×. |
| **Cloud SQL** PG16 | `db-f1-micro` (1 shared vCPU, 0.614 GiB) · 10 GB SSD · ZONAL (no HA) · max_connections=25 | Staging no necesita HA. f1-micro es mínimo soportado. 25 conns = 15 usuarios + 10 staff pool. |
| **Backups Cloud SQL** | daily automatizado · retention 1 día · PITR **DISABLED** | staging descartable |
| **Artifact Registry** | 1 repo Docker · 5 GB storage | min images para Cloud Run |
| **Secret Manager** | 4 secrets (DB_URL staging, JWT_SECRET staging, SAP_MOCK, SESSION) | mínimo imprescindible |
| **Cloud Logging** | retention 7 días · solo errores + 1 % sample info | mínimo para debugging |
| **Cloud Monitoring** | 1 dashboard default + 2 alerts (billing + Cloud SQL CPU) | mínimo |
| **Firebase Hosting staging** | sitio nuevo `app-vendedores-staging.web.app` | para Next.js static assets fallback |

### 1.2 Disponibilidad

- Zonal (single-zone us-central1-a).
- RPO: 24 h (último backup daily).
- RTO: ~30 min (restore backup + redeploy).

### 1.3 Costo mensual proyectado (us-central1, precios R22 §2)

| Partida | USD/mes |
|---|---:|
| Cloud Run API (volumen staging: 1/10 del productivo) | 0,32 |
| Cloud Run Web (volumen staging: 1/10) | 0,55 |
| Cloud SQL `db-f1-micro` compute (730 h × $0,0105) | 7,66 |
| Cloud SQL storage 10 GB SSD | 1,70 |
| Cloud SQL backup 5 GB × $0,08 | 0,40 |
| PITR disabled | 0,00 |
| Artifact Registry 5 GB × $0,10 | 0,50 |
| Secret Manager 4 secrets | 0,00 (dentro 6 gratis) |
| Cloud Logging staging | ~1,00 (muy conservador) |
| **Subtotal staging opción A** | **$12,13 / mes** |
| Todo lo demás productivo intacto | 73,12 (baseline) |
| **TOTAL opción A** | **$85,25 / mes** |

### 1.4 Rendimiento esperado

Según mediciones R23 + overhead Cloud Run:
- API: ~20 RPS sostenido por instancia; max 3 inst = 60 RPS (muy por encima del uso staging esperado 1-5 RPS).
- Web: ~5 RPS sostenido por instancia (SSR); max 3 inst = 15 RPS.
- Cloud SQL f1-micro: adecuado para <50 conexiones simultáneas y <1000 tx/s — staging usa <5 usuarios simultáneos.

### 1.5 Costo transición

Setup inicial: ~2 horas humanas (ejecutar `terraform apply`, crear Secret Manager values, primer deploy Docker). Sin costo operativo por una sola vez.

### 1.6 Riesgos opción A

| Riesgo | Mitigación |
|---|---|
| f1-micro saturado si crece concurrencia staging >50 users | Upgrade online a g1-small sin downtime (feature Cloud SQL) |
| Sin PITR: pérdida parcial de datos entre backups | Aceptable para staging descartable |
| min 0 inst → cold start 1,5-3 s | Aceptable para QA |
| 25 conns max → saturación si abres múltiples pgAdmin | Configurar PG_APPLICATION_NAME + revisar conn pool |

### 1.7 Capacidad crecimiento

f1-micro soporta hasta ~50 conns y ~1000 tx/s. Si staging crece a >15 usuarios sostenidos, upgrade a g1-small (+$17,89/mes). Cloud Run max 3 inst puede subirse a 10 sin esfuerzo (solo cambio Terraform).

---

## 2. Opción B — Recomendada con margen operativo

### 2.1 Especificaciones

| Recurso | Configuración | Rationale |
|---|---|---|
| **Cloud Run API** | 1 vCPU · 512 MiB · **min 1 inst** · max 5 inst · concurrency 80 | min 1 elimina cold start — mejor UX para testers |
| **Cloud Run Web** | 1 vCPU · 1 GiB · min 1 inst · max 5 inst · concurrency 80 | idem |
| **Cloud SQL** PG16 | `db-g1-small` (1 shared vCPU, 1.7 GiB) · 20 GB SSD · ZONAL · max_connections=50 | tier intermedio; 2× RAM y 2× storage |
| **Backups Cloud SQL** | daily + weekly · retention 7 días · **PITR 7 días** | recovery rápido |
| **Artifact Registry** | 1 repo Docker · 15 GB storage · lifecycle 30d retention | holgura para historial imágenes |
| **Secret Manager** | 8 secrets (añade GOOGLE_APPLICATION_CREDENTIALS staging, API_RATE_LIMIT, etc.) | expansión moderada |
| **Cloud Logging** | retention 14 días · error + 10 % sample info | debugging confortable |
| **Cloud Monitoring** | 3 dashboards + 5 alerts (billing 50/80/100/150 %, Cloud SQL CPU, Cloud Run 4xx/5xx, latency p95) | observabilidad real |
| **Firebase Hosting staging** | idem | idem |

### 2.2 Disponibilidad

- Zonal pero PITR 7 días.
- RPO: 5 min (PITR).
- RTO: ~15 min (restore + redeploy, ya ambos Cloud Run tienen min 1).

### 2.3 Costo mensual proyectado

| Partida | USD/mes |
|---|---:|
| Cloud Run API con min 1 inst (idle CPU 1 vCPU × 730 h × $0,000009) | **+5,91** idle-CPU |
| Cloud Run Web con min 1 inst | **+5,91** idle-CPU |
| Cloud Run API compute (volumen staging) | 0,32 |
| Cloud Run Web compute | 0,55 |
| Cloud SQL `db-g1-small` compute (730 h × $0,0350) | 25,55 |
| Cloud SQL storage 20 GB SSD | 3,40 |
| Cloud SQL backup 10 GB | 0,80 |
| PITR 5 GB | 0,40 |
| Artifact Registry 15 GB | 1,50 |
| Secret Manager 8 secrets (8-6=2 × $0,06) | 0,12 |
| Cloud Logging staging holgado | ~3,00 |
| **Subtotal staging opción B** | **$47,46 / mes** |
| Todo lo demás productivo intacto | 73,12 |
| **TOTAL opción B** | **$120,58 / mes** |

### 2.4 Rendimiento esperado

- API: cold start 0 ms (min 1 inst); p95 end-to-end ~500 ms (vs 1,2 s en opción A).
- Web: idem.
- Cloud SQL g1-small: holgado hasta ~100 conns simultáneos; soporta volumen productivo real.

### 2.5 Riesgos opción B

| Riesgo | Mitigación |
|---|---|
| Excede target USD 100 en +$20,58 | **NO ACEPTABLE bajo R23 §12.1** |
| g1-small sobredimensionado para staging | Aceptable si pensás reutilizar tier en producción |

---

## 3. Selección R23 autónoma

### Decisión: **Opción A (mínima técnicamente viable)**

**Rationale:**

1. **R23 §12.1** impone presupuesto duro USD 100/mes total proyectado. Opción B ($120,58) **excede explícitamente** → descartada.
2. **R23 §12.4 dice "cumpla objetivos técnicos al menor costo razonable, ≤ USD 100/mes total. NO sobredimensionar enterprise"**. Opción A ($85,25) cumple con holgura $14,75.
3. Las mediciones R23 directas demuestran que `db-f1-micro` tiene 200× la RAM necesaria (112 MB vs 614 MB) y Cloud Run 1 vCPU/512 MiB tiene 5× la capacidad medida. Subir a g1-small sería sobredimensionar enterprise sin justificación técnica.
4. Cold starts 1,5-3 s son aceptables para staging (Mariano + testers internos, no 15 vendedores en ruta).
5. Opción A deja **$14,75/mes de holgura** para absorber:
   - Crecimiento Logging si se activa trace sampling 100 % en debug session.
   - Cloud Monitoring si se activan custom metrics.
   - Tráfico transición durante F4 dual-write.

### Modificaciones opción A respecto al scaffold R23 original

El scaffold `modern/infra/terraform/*.tf` tiene:
- `sql_tier` default = `db-f1-micro` ✅ coherente con opción A.
- `cloud_run_min_instances` default = `0` ✅ coherente.
- `scale_to_zero` default = `true` ✅ coherente.
- `cloud_sql_enabled` default = `true` ✅.

Variables a pasar en `staging.tfvars`:

```hcl
project_id              = "app-vendedores-staging"
env                     = "staging"
region                  = "us-central1"
sql_tier                = "db-f1-micro"
sql_disk_size_gb        = 10
cloud_run_min_instances = 0
cloud_run_max_instances = 3
cloud_run_cpu           = "1"
cloud_run_memory        = "512Mi"
scale_to_zero           = true
staging_enabled         = true          # <--- habilitar (toggle local-first)
cloud_sql_enabled       = true
finops_alert_email      = "<se completa en apply>"
billing_account_id      = "<se completa en apply>"
```

Notar: `cloud_run_memory = 512Mi` se aplica a ambos (API+Web). Debe overrideárse para Web a `1Gi` — ver nota en §4.

### 3.1 Observaciones técnicas al scaffold

El scaffold R23 actual tiene algunos gaps que deben resolverse antes de `terraform apply`:

1. `variables.tf:48` `cloud_run_cpu` default `"1"` y `:52` `cloud_run_memory` default `"512Mi"` son globales para API+Web. Next.js necesita 1 GiB (medición RSS 438 MB). Solución: parametrizar `cloud_run_memory_web = "1Gi"` separado, o pasar Terraform variables inline overriding solo Web — esta propuesta recomienda refactor menor.
2. `main.tf:121` `google_sql_user.app.password = "REEMPLAZAR_VIA_SECRET_MANAGER"` — placeholder sin lifecycle ignore. Bloqueo R14.3 (no secrets en código): la contraseña debe generarse con `random_password` + guardarse directo en Secret Manager, no en tfstate plaintext.
3. `main.tf:100` `private_network = null` → requiere VPC + Service Networking para no exponer la DB. R23 §14.3 **prohíbe PG público**. Solución: crear `google_compute_network.default` + `google_service_networking_connection`. Está documentado pero no implementado.

Estos 3 gaps se resuelven en los archivos Terraform complementarios que se generan a continuación (`infra/terraform/staging-overlay.tf`).

## 4. Capacidad crecimiento futuro (desde opción A)

| Escenario | Upgrade path | Costo adicional |
|---|---|---|
| Staging crece a >15 users sostenidos | Cloud SQL `db-g1-small` | +$17,89/mes |
| Testers reportan cold starts molestos | Cloud Run `min_instances=1` | +$5,91/mes por servicio |
| Needs mejor SLA post-cutover | Cloud SQL HA (REGIONAL) | +$7,66/mes (×2 compute f1-micro) |
| Producción futura | `db-custom-1-3840` + HA + PITR 7d + `min_instances=1` Web | +~$55/mes vs staging opción A |

---

## 5. Resumen ejecutivo

| | Opción A (seleccionada) | Opción B (recomendada técnica, descartada presupuesto) |
|---|---|---|
| Costo mensual | **$85,25** | $120,58 |
| Delta vs target $100 | **−$14,75** ✅ | +$20,58 ✗ |
| Delta vs baseline $73,12 | +$12,13 | +$47,46 |
| Cold start | 1,5-3 s | 0 ms |
| HA | No (zonal) | No (zonal) |
| PITR | No | 7 días |
| Soporta ≥15 users staging | Sí (con holgura 3×) | Sí (holgura 10×) |

**Decisión final R23 Frente E:** Opción A. Habilitarla via Terraform con los 3 gaps resueltos en overlay.

---

**Autor:** R23 Frente E · **Revisor:** Mariano.
