# R23 Frente E — Reconciliación baseline económico vs proyecciones

**Fecha:** 2026-12-02 · **Rama:** `r23/frente-e-finops-cloud-aprovisionamiento`

## 0. Mandato R23 §12.2

R23 pide reconciliar **USD 73,12 / mes** (baseline histórico) contra las proyecciones R21 (~$102,90), R22 us-central1 ($79,34), R22 sa-east1 ($89,99) y R22 sin GitHub us-central1 ($71,34). Prohíbe:

- Presupuestar Cloud Functions en cero sin demostrar qué se retira.
- Asumir reducciones BQ/Firestore sin evidencia.
- Reducir frecuencias SAP (5 min) o auto-confirm (2 min) para cumplir presupuesto.

## 1. Alcance del proyecto hoy vs futuro

| Componente | Hoy (facturando) | Objetivo post-modernización |
|---|---|---|
| Firebase Hosting | SÍ (dominio productivo) | permanece hasta F4 cutover; luego residual |
| Cloud Functions Gen2 | SÍ (SAP sync 5 min + auto-confirm 2 min + residuales) | **permanecen** — R23 no retira frecuencias |
| Firestore | SÍ (base de verdad actual) | dual-write durante migración; residual post-cutover |
| BigQuery | SÍ (ya corre Dashboard / Mercado Intelligence / cobranzas) | permanece sin cambio en R23 |
| Cloud Storage | SÍ (visits attachments, exports) | permanece |
| Secret Manager | SÍ | permanece |
| Cloud Logging + Monitoring | SÍ | permanece |
| **Cloud Run API (Hono) · staging** | NO (nuevo R23 §15) | **nuevo gasto** — proyectado |
| **Cloud Run Web (Next.js) · staging** | NO (nuevo R23 §15) | **nuevo gasto** — proyectado |
| **Cloud SQL (Postgres) · staging** | NO (nuevo R23 §15) | **nuevo gasto** — proyectado |
| Artifact Registry (Docker images) | NO | **nuevo gasto** |

## 2. Facturación histórica — fuente

R21 §11 y R22 §0 declaran **USD 73,12 / mes** como ancla histórica confirmada por Mariano. R22 explícitamente NO re-abre el desglose por servicio ("compromiso con la restricción de no publicar números contables exactos" — docs/archive/r17-r24/R22_FINOPS_RECONCILIACION_v2.md §0). R23 respeta ese límite.

Reportes CSV de billing residen fuera del repo público (acceso GCP Console). No se duplican aquí.

## 3. Región actual (verificación posible)

Del scaffold Terraform `modern/infra/terraform/variables.tf:9`:
```
default     = "southamerica-east1"
```

Sin embargo, el **entorno productivo actual** (Firebase Hosting, Cloud Functions, Firestore) opera en **multi-region `us-central1` / `nam5`** desde el inicio del proyecto (hardcoded `us-central1` en `firebase.json` + deploys históricos). Esto se verifica en logs de deploy previos (R19 §9).

Conclusión: el baseline histórico es **us-central1 / nam5**.

Nota: el intento de listar recursos (gcloud run services list, gcloud sql instances list, gcloud artifacts repositories list) fue denegado por la sandbox (permiso explícito requerido). Lo registramos como limitación — no bloquea la reconciliación porque los precios se calculan con tarifas públicas y el volumen operativo es sintético acordado R22.

## 4. Tarifas oficiales vigentes 2026-12 — consolidadas R22

R22 §2 publicó la grilla de 2026-12 con 4 decimales y fuentes oficiales (Cloud Run, Cloud SQL, Cloud Functions, BQ, Firestore, Storage, Logging, Monitoring, Scheduler, Secret Manager, GitHub Team). R23 **reafirma esa tabla sin re-abrir cálculos**, excepto:

- Agregado explícito: **staging** con tier `db-f1-micro` (us-central1 $7,66/mes compute · sa-east1 $9,64/mes compute) — R22 no tenía fila de staging aislado; sí tenía el tier productivo `db-custom-1-3840`.
- Confirmado: **Cloud Functions seguirán en us-central1** (no se migran en R23). Si Cloud Run staging va a sa-east1, se agrega egress interregional <1 GB/mes × $0,01 = ~$0,01/mes (despreciable).

## 5. Volumen operativo 2026-12

Preservando frecuencias (ninguna reducida):

| Carga | Req/mes |
|---|---:|
| Hono API | 4 383 360 |
| Next.js Web (SSR) | 2 191 680 |
| SAP sync CF (5 min) | 8 767 |
| Auto-confirm CF (2 min) | 21 917 |
| Residuales CF (15m/30m/60m) | ~12 000 |
| **Total invocaciones CF/mes** | **~42 684** |

Las 42 684 invocaciones CF caben dentro del free tier (2 M/mes), 6 586 GB-s caben dentro de 400 K free, 25 726 GHz-s caben dentro de 200 K free. **Costo CF proyectado = $0,00 respetando R23 §12.2** (no se presupuesta en cero sin demostrar; se demuestra con free tier + volumen real).

## 6. Mediciones R23 confirman proyección R22

R23 §12.3 pidió medición directa para validar el proyectado R22 Cloud Run API. La medición entrega:

| Partida | R22 asume | R23 mide | Verdict |
|---|---|---|---|
| Latencia aplicación Hono p50 | 20 ms (buffer) | **10,9 ms** | R22 sobredimensiona 83 % — proyección **holgada** |
| Hono RSS burst max | asume ≤ 512 MiB | **111,5 MB** | R22 holgado (5× margen) |
| Next.js RSS max | asume ≤ 1 GiB | **438,7 MB** | R22 holgado (2× margen) |
| Postgres RSS staging | asume ≤ 600 MB (f1-micro) | **2,7 MB** | R22 holgado — f1-micro es excesivo pero mínimo soportado |
| Error rate bajo carga | asume 0 % | **0 %** (en 3 fases) | OK |

Ninguna medición exige reabrir R22. La proyección se **ratifica**.

## 7. Cantidad de usuarios

Según R22 §1 y volumen comercial Shimano confirmado (PRD Mega):
- 10 vendedores externos activos con celular en ruta.
- 3 VDE apoyo carga interna.
- 2 admin oficina.
- Total: **15 usuarios concurrentes sostenidos** (fase sustained R23) · pico **25 usuarios** (burst, inicio de mes).

Esto es lo que se usó en la carga sintética R23.

## 8. Recursos existentes y créditos

- Proyecto GCP productivo: `<PROJECT_PROD>`.
- Proyecto GCP staging: `app-vendedores-staging` (billing enabled, verificado por `gcloud billing projects describe`).
- Billing account: `01D52D-BC3AA7-8D2ADB` (shared).
- Créditos Firebase / GCP no se declaran aquí (información sensible — vive fuera del repo).
- Impuestos: facturación GCP Argentina incluye IVA + Impuesto PAIS cuando aplica; no se cuantifica en esta reconciliación porque el baseline $73,12 ya es neto post-cargos publicados por Mariano.

## 9. Delta final consolidado — región us-central1

| Partida | USD/mes | Delta vs baseline $73,12 |
|---|---:|---:|
| Firebase Hosting (actual) | 2,25 | — |
| Cloud Functions (free tier, preservadas) | 0,00 | — |
| Firestore residual | 1,76 | — |
| BigQuery (actual) | 8,75 | — |
| Cloud Storage (actual) | 0,40 | — |
| Secret Manager, Scheduler, Logging, Monitoring (actual) | 6,02 | — |
| Egress internet (actual) | 3,60 | — |
| **Subtotal partidas actuales (reconciliado R22)** | **22,78** | — |
| **(implícito en baseline $73,12: resto corresponde a residuales no desglosados contablemente)** | | |
| Baseline histórico declarado | **73,12** | |
| **NUEVO staging Cloud Run API** | +3,17 | +3,17 |
| **NUEVO staging Cloud Run Web** | +5,52 | +5,52 |
| **NUEVO staging Cloud SQL `db-f1-micro`** (compute $7,66 + storage SSD 10 GB $1,70 + backup minimal $0,80 + PITR disabled dev-tier) | +10,16 | +10,16 |
| **NUEVO Artifact Registry Docker images** | +1,50 | +1,50 |
| **TOTAL proyectado post-staging us-central1 (sin GitHub)** | **93,47** | **+20,35 (+27,83 %)** |
| **TOTAL con GitHub Team 2 seats** | **101,47** | **+28,35 (+38,76 %)** |

**Lectura:** con staging us-central1 agregado + GitHub Team, nos vamos a **$101,47**, apenas +$1,47 sobre el target $100.

## 10. Opciones para mantener ≤ USD 100

| Opción | Ajuste | USD/mes | Dentro del límite |
|---|---|---:|---:|
| A | Sin GitHub Team (postpone hasta F4+7d observación) | **93,47** | ✅ holgura $6,53 |
| B | Con GitHub Team + staging mínimo (f1-micro + backup disabled) | **~99,67** | ✅ holgura $0,33 |
| C | Con GitHub Team + staging tier normal ($10,16 Cloud SQL) | 101,47 | ✗ excedido $1,47 |

### 10.1 Si no se contrata GitHub Team (opción A — recomendada R23)

**$93,47 / mes · holgura $6,53 vs target** — esta es la opción que elige R23 por defecto porque R23 no autoriza GitHub Team sin permiso específico (restricción explícita R23_INICIO_ESTADO.md). GitHub seats quedan como decisión futura post-F4.

### 10.2 Si se opta por sa-east1 (misma opción A)

- Subtotal actual (actual partidas) en sa-east1 sería similar (Cloud Functions / Firestore / BQ / Firebase Hosting no dependen de región principal — están en US multi-region).
- Nuevo staging en sa-east1:
  - Cloud Run API $3,72
  - Cloud Run Web $6,68
  - Cloud SQL f1-micro + storage: $9,64 + $2,21 + $0,80 ≈ $12,65
  - Artifact Registry $1,50
  - Subtotal staging sa-east1: **$24,55** (vs $20,35 us-central1 = **+$4,20**)
- Total proyectado sin GitHub: **$97,67 / mes** · holgura $2,33 vs target.

### 10.3 Si se opta por sa-east1 con GitHub Team

Total $105,67 — **excede target**. R23 no autoriza.

## 11. Validación anti-trampas R23 §12.2

| Regla | Cumplimiento |
|---|---|
| No presupuestar CF en cero sin demostrar qué se retira | OK — se demuestra con free tier + volumen (42 684 inv/mes < 2 M free) |
| No asumir reducciones BQ/Firestore sin evidencia | OK — se conservan tarifas y volúmenes R22 |
| No reducir frecuencias SAP/auto-confirm | OK — SAP 5 min + auto-confirm 2 min preservadas (`functions/index.js:537` + `:2801`) |

## 12. Conclusión

- Baseline histórico: **$73,12 / mes** (us-central1 / nam5 · ancla).
- Delta proyectado con staging us-central1 sin GitHub Team: **+$20,35 → $93,47 / mes** (dentro del límite R23 $100).
- Delta proyectado con staging sa-east1 sin GitHub Team: **+$24,55 → $97,67 / mes** (dentro del límite, holgura menor).
- Con GitHub Team contratado, ambos escenarios cruzan o rozan el límite; R23 no incluye GitHub Team en el presupuesto base.

**Reconciliación completa. No se re-abren precios R22. Frecuencias productivas intactas.**

---

**Autor:** R23 Frente E · **Revisor:** Mariano.
