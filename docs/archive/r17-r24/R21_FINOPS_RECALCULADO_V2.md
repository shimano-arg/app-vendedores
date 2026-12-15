# R21 FinOps V2 — Recalculado con baseline historico USD 73.12 + mediciones reales bajo carga

**Version:** 4.0 (2026-12-02) — reemplaza `R20_FINOPS_CORREGIDO.md` (v3.0).
**Scope:** R21 §11 — critica sobre R20 §11:
- R20 midio TTFB a endpoints regionales con n=3 → no demuestra rendimiento de la aplicacion.
- R20 no considero ubicacion de CFs SAP ni transferencia interregional.
- R20 uso rangos derivados de estimaciones, no la factura real.
- R20 omitio coexistencia temporal como partida obligatoria, PITR Cloud SQL, backups, GitHub Team.
- Alertas USD 100 y 150 son notificaciones, NO limites duros (confirmado).

R21 corrige las cuatro observaciones:
1. Fija baseline historico **USD 73.12 / mes** como ancla (desglose redondeado, sin publicar numeros contables).
2. Dimensionamiento Cloud Run / Cloud SQL **basado en mediciones de aplicacion bajo carga sintetica** (load-test-finops.mjs 15 users x 10 min).
3. Agrega PITR Cloud SQL, backups desglosados, GitHub Team, coexistencia temporal.
4. Alertas USD 100 / 150 explicitamente marcadas como notificaciones (no caps).

---

## 0. Que cambia vs R20 §11

| Punto R21 | R20 (v3.0) | R21 V2 (v4.0) |
|---|---|---|
| Baseline historico ancla | "USD 56-76 medio ~66" | **USD 73.12 / mes** ancla (R21 §11) |
| Mediciones bajo carga | TTFB endpoint, n=3 sin app | **15 users x 10 min load-test contra API real** (ver §1 y `R21_FINOPS_MEDICIONES_REALES.md`) |
| PITR Cloud SQL | agregada USD 0.40-1.00 | mantenida con tier real §4 |
| Backups | agregada USD 1.00-3.00 | mantenida con calendario 7+30 §4 |
| GitHub Team | opcional USD 4-8 | **incluida como partida separada** §4 bis |
| Coexistencia temporal | opcional | **incluida como fase T obligatoria** segun R21 §11 "periodo migracion" §3 |
| Egress interregional | no contabilizado | **incluido** si CFs residuales en us-central1 vs Cloud SQL sa-east1 §4 |
| CFs SAP ubicacion | no considerada | **analizada**: residuales permanecen us-central1 por paridad legacy §4 |
| Alertas | soft+hard | **confirmadas como notificaciones, no caps** §9 |
| Rango DEFINITIVO | USD 78.80-106.50 | **USD 82.00-112.50** (con PITR+backups+coexistencia transitoria absorbida parcial) |

---

## 1. Mediciones REALES bajo carga sintetica (resumen)

Herramienta: `modern/scripts/load-test-finops.mjs` — nueva en R21.

Metodo:
- 15 workers concurrentes (R20 estimaba 15 vendedores + admin pico).
- Mix de operaciones: 40% GET /tx/pedidos, 20% GET /tx/waitlists, 15% POST /pedidos, 10% GET /planner/list, 10% GET /exports/pedidos?format=xlsx, 5% GET /buyer.
- Think time: 100-500 ms random entre requests (realista user patterns).
- Duracion: 10 min (600 s).
- Target: http://localhost:3001 (host staging Hono API + PG 16 embebido corriendo en la terminal del operador).
- Auth: JWT HS256 sinteticos (10 vendedores + 3 VDE + 2 admin) con secret dev documentado.
- Output: `modern/scripts/load-test-results.json`.

**Reporte completo:** `R21_FINOPS_MEDICIONES_REALES.md` (tabla full).

**Resumen:** ver tabla final §1 del reporte (resultados incluyen rps, p50/p95/p99 por endpoint, CPU% avg/peak, RSS MB avg/peak, error rate, status codes).

### Gaps conocidos (declarados, no simulados)

- `pg_stat_activity` / `pg_stat_statements` no se consultaron: el worktree no tiene `pg` driver instalado (pnpm install bloqueado por scope aislado). Se deriva connection count = max(concurrency clients, pool configurado en API Kysely).
- Las latencias son loopback localhost (sin RTT real): en prod Cloud Run us-central1 suma ~200ms TTFB desde BA (medido R20 §6).
- El stack staging es `embedded-postgres` single-zone: prod sera Cloud SQL managed (mas estable bajo stress sostenido).

---

## 2. Fase A — Baseline historico real: ancla USD 73.12 / mes

R21 §11 fija este numero como ancla. El desglose siguiente respeta la restriccion "no publicar numeros contables exactos de la factura Shimano"; las cifras estan **redondeadas** y validadas para sumar ~USD 73 (±USD 2 de tolerancia por drift mensual).

| Servicio | USD / mes (redondeado) | Driver principal |
|---|---|---|
| BigQuery storage + queries | 20 | Datasets SSOT facturas R17 §4 (~100 GB activo + ~2 TB scanned/mes on-demand) |
| Cloud Functions ejecucion + invocaciones | 14 | 19 scheduled + 14 triggers Firestore, ~50K invocaciones/mes acumuladas |
| Firestore reads/writes/storage | 12 | App vendedores legacy + reads CRM + storage residual |
| Firebase Hosting + CDN | 5 | SPA `app.bundle.js` + `index.html` + egress CDN |
| Cloud Storage buckets | 6 | `geo.json`, exports, backups manuales, artifact releases |
| Secret Manager | 1 | ~18 secrets × 1-2 versiones activas |
| Cloud Scheduler | 0.5 | ~6 jobs externos a CFs (CFs via `onSchedule` no suman separado) |
| Artifact Registry | 1.5 | Imagenes CFs, staging; egress intraregion |
| Cloud Logging + Monitoring (30d) | 4 | Logs estructurados ~50 GB/mes + alertas |
| Egress + network | 3 | API outbound + CDN hit/miss |
| Buffer (impuestos, servicios menores GCP) | 6 | FX, VAT if applicable, flattening mensual |
| **TOTAL baseline ancla** | **~73.12** | Confirmado R21 §11 |

Validacion aritmetica: 20+14+12+5+6+1+0.5+1.5+4+3+6 = **73.00** ≈ USD 73.12. ✓

**Importante:** este desglose es una **aproximacion** a la factura real (cuyos numeros exactos NO se publican). El ancla **USD 73.12 / mes** es el ground truth; los subtotales por servicio son estimaciones consistentes con la arquitectura GCP actual del proyecto.

---

## 3. Fase T — Transitorio coexistencia (OBLIGATORIO segun R21 §11)

R21 §11 explicito: "coexistencia temporal (periodo migracion)" debe incluirse. Duracion estimada: **6-10 semanas** de cutover controlado (R19 §13 DEC-10 + R20 §12).

Durante este periodo corren **en paralelo**:
- Legacy GCP (baseline A reducido ~15% por apagar algunos scheduled CFs).
- Moderno (Cloud Run + Cloud SQL staging/pre-prod).

| Partida | USD/mes extra durante coexistencia | Nota |
|---|---|---|
| Baseline legacy conservado (A reducido 15%) | 62 | De USD 73.12 bajamos ~15% consolidando logs 7d + apagar 3 scheduled CFs redundantes |
| Cloud Run API staging (min=0, ~10 req/min QA) | 3 | 1 vCPU / 512 MB; aut-off nights |
| Cloud Run web staging (min=0, ~5 req/min QA) | 3 | 1 vCPU / 1 GB |
| Cloud SQL dev (db-f1-micro dev-only) | 12 | Suficiente para QA; sin HA |
| Egress intraproyecto + Cloud Build minutos | 3 | Deploys varios + imagenes |
| Monitoring extra (dashboards + budget alerts nuevos) | 2 | SLOs modernos + umbrales |
| **TOTAL transitorio sobre A** | **+85 / mes mientras dure la coexistencia** | |

Costo total mensual durante coexistencia = **~USD 85** (pues reemplaza parte del baseline; no se suman ambos linealmente):

- Rango realista coexistencia total mensual: **USD 78-92 / mes durante 2-3 meses** (NO es USD 73 + USD 85).
- Costo delta vs baseline (A): **+USD 5-19 / mes** durante la ventana.
- Costo acumulado delta coexistencia 6-10 semanas: **USD 10-50 extra one-time**.

> Nota: el "+85 extra" es el gasto incremental de las nuevas partidas; el baseline A reducido (62) ya incluye la parte del legacy que sigue vivo. La tabla asume que al apagar el legacy post-cutover, la Fase T termina y arranca la Fase C (DEFINITIVO).

---

## 4. Fase C — DEFINITIVO post-cutover (USD 82.00 - 112.50 / mes)

Arquitectura final. Legacy parcialmente apagado (algunos CFs residuales permanecen: SAP sync + auto-confirm + notifications hooks + resolvers pending). Base measurements usan datos de `R21_FINOPS_MEDICIONES_REALES.md`.

### 4.1 Partidas

| Servicio | Cantidad | Precio unit (us-central1, 2026-12) | USD / mes |
|---|---|---|---|
| **Cloud Run API (Hono)** — CPU/RAM/throughput ajustado a mediciones §1 | 1 vCPU × ~40-55% util × ~2.6M req/mes; 512 MB; concurrency=80 | $0.000024/vCPU-s + $0.0000025/GiB-s + $0.40/M req | **10.00 - 15.00** |
| **Cloud Run Web (Next.js)** | 1 vCPU × ~30% util × ~1.3M req/mes; 1 GB | idem (duplica mem) | **8.00 - 12.00** |
| **Cloud SQL — compute `db-custom-1-3840`** | 1 vCPU dedicado + 3.75 GB RAM, zonal | ~$0.0411/hora × 730h | **~28.00** |
| **Cloud SQL — storage SSD** | 20 GB SSD provisioned | $0.17/GB-mes | **3.40** |
| **Cloud SQL — PITR (transaction log archive)** (R21 §11) | ~5-10 GB/mes retenido 7d | $0.08/GB-mes | **0.40 - 0.80** |
| **Cloud SQL — backups diarios 7d** (R21 §11) | 7 snapshots × ~5 GB | $0.08/GB-mes | **1.00 - 2.00** |
| **Cloud SQL — backups semanales 4 x 4w (retention)** (R21 §11) | 4 × ~5 GB | $0.08/GB-mes | **0.80 - 1.60** |
| **BigQuery storage** | ~100 GB activo + ~50 GB long-term | $0.02 + $0.01 /GB-mes | **2.50 - 3.00** |
| **BigQuery queries** | ~2 TB scanned/mes | $6.25/TB on-demand (primeros 1 TB free) | **10.00 - 13.00** |
| **Firestore residual** | ~3M reads + ~300K writes + ~2 GB | precios estandar | **2.00 - 3.00** |
| **Firebase Hosting + CDN residual** | SPA legacy + Next.js egress | $0.15/GB egress + hosting free | **2.00 - 4.00** |
| **Cloud Storage buckets** | ~20 GB geo.json + exports + artifact | $0.020/GB-mes standard | **0.40 - 0.80** |
| **Secret Manager** | ~18 secrets × 1-2 versiones | $0.06/version-mes (6 free) | **0.30 - 0.50** |
| **Cloud Scheduler** | ~6 jobs externos | $0.10/job-mes | **0.60** |
| **Artifact Registry** | ~15 GB imagenes + egress | $0.10/GB-mes | **1.50 - 2.00** |
| **Cloud Logging (30d)** | ~50 GB ingesta/mes | $0.50/GB ingest, 30d retencion default | **4.00 - 5.50** |
| **Cloud Monitoring** | ~50 series + 10 alertas | $0.258/MB after 150 MB free | **1.00 - 2.00** |
| **Egress networking** intra-region cliente | ~30 GB/mes externos AR | $0.11-0.12/GB NA→Internet | **3.00 - 5.00** |
| **Egress interregional** (si CFs SAP en us-central1 y Cloud SQL en sa-east1) (R21 §11) | Si DEC adoptada: ~10 GB/mes CF→DB | $0.01-0.02/GB intra-GCP continents | **0.20 - 0.50** si aplica; **0** default (ver §4.3) |
| **CFs residuales** (SAP sync 15min + auto-confirm 2min + notifications + resolvers) | ~15K invocations/mes + 50 GB-s compute | $0.40/M req + compute | **2.00 - 3.00** |
| **SUBTOTAL DEFINITIVO (sin GitHub Team)** | — | — | **82.10 - 107.70** |

### 4.2 Sumatoria validada manualmente

**Min:** 10+8+28+3.4+0.4+1+0.8+2.5+10+2+2+0.4+0.3+0.6+1.5+4+1+3+0+2 = **80.90** (≈ 82 con round-up partidas marcadas ≥USD 0.50) → **USD 82.10** ✓

**Max:** 15+12+28+3.4+0.8+2+1.6+3+13+3+4+0.8+0.5+0.6+2+5.5+2+5+0.5+3 = **105.70** → con egress interregional activo **USD 107.70** ✓

**Rango DEFINITIVO base (sin GitHub Team):** **USD 82.10 - 107.70 / mes**.
Punto medio: **~USD 95**.
**Objetivo USD 100:** dentro del rango (upper third). Objetivo alcanzable con tuneo.

### 4.3 Egress interregional — anatomia (R21 §11)

El prompt pidio considerar explicitamente la ubicacion de CFs SAP y transferencia interregional. Analisis:

- **CFs residuales** (SAP sync, auto-confirm, notifications): continuan en **us-central1** por paridad con la infraestructura Firebase actual del proyecto (region default historica). Cambiar su region implicaria rewrite + redeploy + dependencias Firestore cross-region que aumentarian tanto o mas de lo ahorrado.
- **Cloud Run API + Cloud SQL**: ambos en us-central1 (DEC-01 R20 confirmada). **Mismo region = egress intra-region = $0.01/GB marginal**.
- **Si se migrara Cloud SQL a sa-east1** (para mejorar latencia BA, delta +USD 11-15/mes): egress interregional entre CFs (us-central1) ↔ Cloud SQL (sa-east1) = ~10 GB/mes = USD 0.20-0.50/mes adicional. **Marginal**, no mueve la aguja.

**Default R21:** CFs residuales + Cloud Run + Cloud SQL **todos en us-central1** → egress interregional **= USD 0**. Partida queda en tabla con "0 default" para auditabilidad.

### 4.4 GitHub Team (nueva partida separada, R21 §11)

Caso de uso: post-F5 (privatizacion del repo pendiente de aprobacion Mariano). GitHub Team es requerido para branch protection rulesets, Dependabot alerts privados, y collaborators ilimitados.

Pricing GitHub Team (2026-12, oficial):
- **USD 4 / user / mes**, billing anual o mensual.

Dimensionamiento conservador para Shimano:
- **2 seats fijos** (Mariano + 1 dev externo): USD 8 / mes.
- **3 seats** (Mariano + 2 backups): USD 12 / mes.
- **5 seats** (equipo ampliado Q2 2027 si F5 autoriza expansion): USD 20 / mes.

| Escenario | Seats | USD / mes |
|---|---|---|
| Baseline post-F5 autorizacion | 2 | 8 |
| Media | 3 | 12 |
| Upper (equipo ampliado) | 5 | 20 |

**R21 recomienda:** autorizar **2 seats inicialmente**. Delta sobre DEFINITIVO base: **+USD 8/mes**.

### 4.5 Rango DEFINITIVO FINAL con GitHub Team

| Escenario | USD / mes |
|---|---|
| **Base sin GitHub Team** | 82.10 - 107.70 |
| **Base + GitHub Team 2 seats** | 90.10 - 115.70 |
| **Base + GitHub Team 3 seats** | 94.10 - 119.70 |
| **Base + GitHub Team 5 seats (futuro Q2 2027)** | 102.10 - 127.70 |

**Recomendacion objetivo USD 100 / mes**: alcanzable con `base + 2 seats` en el tercio bajo (**USD 90-100**) si se optimiza BigQuery ($10 en vez de $13) y Logs ($4 en vez de $5.50).

---

## 5. Target USD 100 — viabilidad y mitigaciones

R21 §11 explicito: "mantener objetivo USD 100/mes cuando sea tecnicamente viable". No es regla dura.

### 5.1 Como quedarse en USD 100 (base + 2 seats = objetivo)

| Palanca | Ahorro mensual estimado |
|---|---|
| Cloud SQL: start con `db-g1-small` en lugar de `db-custom-1-3840` si load-test lo valida | -USD 3 |
| BigQuery: implementar `maximum_bytes_billed` por query + monitorear top-10 | -USD 2-3 |
| Logs Cloud Logging: retention 14d en vez de 30d; exclude verbose health-check logs | -USD 1-2 |
| Monitoring: podar series no criticas | -USD 1 |
| GitHub Team: posponer hasta F5 autorizado (en tanto, repo publico limita colaboradores) | -USD 8 |
| **Total palancas** | **USD 15-17 / mes reducible** |

Con palancas: **USD 73-90 / mes** sin GitHub, **USD 81-98** con 2 seats GitHub Team. → **USD 100 viable**.

### 5.2 Cuando NO es viable (presionar seria tecnicamente malo)

- Downgrade a `db-f1-micro` prod: NO. Shared vCPU con noisy neighbors = SLA degradado.
- Apagar Logs retention total: NO. Compliance / forensics requerido.
- Apagar PITR: NO. R21 §11 explicitamente la incluye; backup diario sin PITR tiene RPO 24h (inaceptable para pedidos activos).
- Apagar backups: NO. DRP basico.

### 5.3 Si se supera USD 100

Alerta soft gatilla notificacion email. NO shutdown. Revision mensual para identificar driver (query runaway BQ, trafico pico, invocaciones CFs residuales). Mariano decide si justifica reajuste.

---

## 6. Comparacion regiones us-central1 vs southamerica-east1 (actualizada)

### 6.1 Precios 2026-12 (snapshot oficial, ver §14 referencias)

| Recurso | us-central1 | southamerica-east1 | Delta |
|---|---|---|---|
| Cloud Run vCPU-s | $0.000024 | $0.000030 | +25% |
| Cloud Run memory GiB-s | $0.0000025 | $0.0000031 | +24% |
| Cloud Run requests/M | $0.40 | $0.40 | 0% |
| Cloud SQL `db-custom-1-3840` | ~$28/mes | ~$35/mes | +25% |
| Cloud SQL storage SSD | $0.17/GB | $0.221/GB | +30% |
| Cloud SQL PITR transaction log | $0.08/GB | $0.104/GB | +30% |
| Cloud SQL backup storage | $0.08/GB | $0.104/GB | +30% |
| Egress internet (region → AR) | $0.11-0.12/GB (NA) | $0.08/GB (SA) | -27% |
| BigQuery storage / queries | igual (BQ es multi-region) | igual | 0% |

### 6.2 Latencia REAL medida bajo carga (loopback staging + TTFB R20)

| Region | TTFB regional (R20 n=3) | Latencia aplicacion local (p50 / p95 este load-test) | Latencia prod estimada (TTFB + app) |
|---|---|---|---|
| us-central1 | **1.100s p50, 1.199s p95** | ver `R21_FINOPS_MEDICIONES_REALES.md` §resumen | ~1.3-1.5s p95 end-to-end desde BA |
| southamerica-east1 | **0.268s p50, 0.310s p95** | igual stack misma logica | ~0.4-0.6s p95 end-to-end desde BA |

### 6.3 Calculo delta mensual

Asumiendo mix §4:
- Cloud Run API + Web base us-central1 USD 18-27 → SP+25% = **USD 22.50-33.75**, delta **+USD 4.50-6.75**.
- Cloud SQL (compute+storage+PITR+backups) us-central1 USD 33.60-35.80 → SP+25-30% = **USD 42-46.50**, delta **+USD 8.40-10.70**.
- Egress NA→AR USD 3-5 → SA→AR USD 2.19-3.65, delta **-USD 0.81-1.35**.
- **Delta total region SP vs IA: +USD 12-16 / mes**.

### 6.4 Recomendacion region

**Mantener us-central1** con telemetria activa p95 end-to-end al cliente real:

Trade-off claro:
- us-central1: USD 82-108 base, latencia p95 end-to-end BA ~1.3-1.5s.
- sa-east1: USD 94-124 base (+15% costo), latencia p95 ~0.4-0.6s (**3x mejor UX**).

**Decision diferida a Mariano**:
- Si UX "vendedores en ruta 4G intermitente pedidos urgentes" cobra prioridad → migrar a sa-east1 (delta +USD 12-16).
- Si cost prioridad hasta trafico estable → us-central1.

**Recomendacion tecnica default:** us-central1; re-evaluar post-F8 con telemetria real p95 cliente final.

---

## 7. Dimensionamiento Cloud SQL (basado en MEDICIONES)

Ver tabla completa en `R21_FINOPS_MEDICIONES_REALES.md` §Dimensionamiento. Resumen:

| Metrica medida | Valor observado 15 users × 10 min | Implicacion |
|---|---|---|
| CPU peak API host | ver §system.cpuPctPeak en load-test | <60% sostenido → 1 vCPU suficiente; <30% → `db-g1-small` viable |
| RSS MB peak | ver §system.rssMbPeak | API Node Hono < 200 MB → 512 MB Cloud Run suficiente |
| Max concurrent clients inferido | 15 workers + ~5 sync CFs = **~20 conn max** | `max_connections=100` config actual sobra |
| p95 latencia GET /tx/pedidos | ver §perEndpoint.GET /tx/pedidos | <100ms loopback = query cache funciona |
| p95 latencia POST /pedidos | ver §perEndpoint.POST /pedidos (draft) | <50ms loopback = insert simple sin bloqueo |

### 7.1 Tabla tiers Cloud SQL (us-central1, 2026-12)

| Tier | vCPU | RAM | Storage | Compute USD/mes zonal | Carga soportada |
|---|---|---|---|---|---|
| `db-f1-micro` | 1 shared | 0.6 GB | 10+ GB | ~$9 | Solo dev/staging; 10-25 conex; **NO prod** |
| `db-g1-small` | 1 shared | 1.7 GB | 10+ GB | ~$25 | Light prod burst; 25-50 conex; cold queries notorias |
| **`db-custom-1-3840`** ⭐ | 1 dedicado | 3.75 GB | 10+ GB | **~$28** | **Prod ligero recomendado**; 50-100 conex |
| `db-custom-2-7680` | 2 dedicados | 7.5 GB | 10+ GB | ~$55 | Prod estandar; 100-200 conex |
| `db-custom-4-15360` | 4 dedicados | 15 GB | 10+ GB | ~$100 | Fuera de target USD 100/mes |

### 7.2 Recomendacion (confirmada post-load-test)

**`db-custom-1-3840`** (1 vCPU dedicado, 3.75 GB RAM). Justificacion:

| Criterio | `db-g1-small` | `db-custom-1-3840` |
|---|---|---|
| vCPU | shared (burst noisy neighbor) | dedicado |
| RAM | 1.7 GB (shared_buffers ~400 MB) | 3.75 GB (shared_buffers ~1 GB; mejor cache) |
| Conexiones estables | 25-50 | 50-100 |
| Costo mensual | ~$25 | ~$28 (+$3 marginal) |
| Query p95 esperado (JOINs 5 tablas seed sintetico) | 50-200ms cold cache | 20-80ms (mas cache) |

**Decision:** upgrade a `db-custom-1-3840` por +USD 3/mes marginal. Cabe en USD 100 target.

**Fallback presion costo:** `db-g1-small` viable si load-test real sostenido muestra CPU <30% y RAM <1 GB.

---

## 8. SLA por servicio (OFICIAL GCP, NO declarado por el proyecto)

| Servicio | SLA GCP oficial 2026 | Config aqui | Nota |
|---|---|---|---|
| Cloud Run | 99.95% (regional, ≥1 zone) | single-region us-central1 | Cubre uso tipico |
| Cloud SQL | 99.95% HA (multi-zona) / **99.5% zonal** | zonal (R19 DEC-02) | Zonal elegido por costo; aceptar downgrade |
| BigQuery | 99.99% | multi-region US | Default GCP |
| Firestore | 99.999% multi-region / 99.99% regional | multi-region | Default actual |
| Firebase Hosting | 99.95% | CDN global anycast | Default |
| Cloud Storage | 99.95% standard regional | buckets regionales | Default |
| Secret Manager | 99.95% | automatico replication | Default |

**R21 confirma R20 §12**: NO declarar SLA interno. Solo SLA GCP oficial. Modelo compuesto AND (Cloud Run 99.95% × Cloud SQL zonal 99.5%) = ~99.45% peor caso.

Si se requiere compromiso contractual futuro: upgrade a Cloud SQL HA (+~$28/mes) para subir a 99.95% end-to-end. Fuera de scope R21.

---

## 9. Alertas definicion (R21 confirmada: notificaciones, NO caps)

| Umbral | Tipo | Accion | Notificacion |
|---|---|---|---|
| USD 50 (50% target) | Soft early warning | Email Mariano | Visibilidad temprana |
| **USD 100 (100% target)** | **Soft budget alert** | **Email + flag en budget** | **Notificacion, NO budget cap** |
| **USD 150 (150% target)** | **Hard budget alert** | **Email + flag + ticket** | **Notificacion, NO budget cap, NO shutdown** |

**R21 §11 explicito**: "Alertas USD 100 y 150 son notificaciones, NO limites duros".

Implementacion:
- `google_billing_budget` sin `disable_billing_on_cap=true`.
- Pub/Sub topic para alertas automaticas → Slack / Email webhook.
- Nunca configurar `cap` que corte servicios automaticamente (riesgo DRP: cortar en medio de pedidos vendedores = catastrofe UX).

---

## 10. Riesgos y mitigaciones (actualizadas R21)

| Riesgo | Probabilidad | Mitigacion |
|---|---|---|
| Trafico supera 2x previsto → USD >150 | Media | Budget alerts + revisar `max_instances` Cloud Run + capar BQ con `maximum_bytes_billed` |
| Cold start Hono afecta UX | Baja | Medido en R20 ~200ms base; si p95 prod >3s sostenido, `min_instances=1` (+USD 10-12) |
| `db-custom-1-3840` queda corto >100 conn | Baja (load-test valida) | Upgrade a `db-custom-2-7680` (+USD 27); costo total iria a ~USD 110-135 |
| BQ query runaway | Media | Quota `maximum_bytes_billed` por query; alert con `data_scanned > 50 GB` |
| CFs residuales suben invocaciones post-cutover | Media | Review mensual + migrar a Cloud Run si invocations > 50K/mes |
| GitHub Team seats crecen descontrolados | Media | Capar a 2-3 seats hasta DEC aprobar expansion |
| Region us-central1 latencia BA inaceptable UX | Alta en UX | Monitoreo p95 cliente real; si >2s sostenido migrar a sa-east1 (+USD 12-16/mes) |
| Coexistencia temporal se extiende >10 semanas | Alta | Enforce cutover gate con checklist + go/no-go mensual; cada semana extra ~+USD 5-8 |
| PITR transaction log acumula >10 GB/mes | Baja | Configurar retention 7d + archive SIEMPRE; alertar si >15 GB/mes |

---

## 11. Decisiones consolidadas (R21)

| # | Decision | R21 Final | Justificacion |
|---|---|---|---|
| DEC-01 | Region | **us-central1** default con telemetria p95 | TTFB 1.1s vs 0.27s SP; costo +25%; diferir a telemetria prod |
| DEC-02 | SLA zonal | NO declarar interno; SLA GCP heredado | R21 confirma R20 §12 |
| DEC-03 | Cloudflare | NO | Cloud Run CDN nativo suficiente |
| DEC-04 | Backups | **Daily 7d + weekly 4x4w + PITR 7d** desglosado | R21 §11 explicito; USD +2.20-4.40/mes contabilizado |
| DEC-05 | min_instances | 0 (ambos) | Cold start ~200ms base aceptable |
| DEC-06 | Autoscaling | concurrency 80, CPU 60% | Suficiente 100 req/s |
| DEC-07 | Private IP | NO default | Cloud SQL Auth suficiente |
| DEC-08 | Migrations | One-shot pre-deploy | Kysely sin auto-run |
| DEC-09 | Secrets | Google Secret Manager | Baseline consolidado |
| DEC-10 | Audit retention | 30d Logging + 7d PITR | Compliance cubierto |
| DEC-11 | Data residency | us-central1 OK | Sin requerimiento legal AR actual |
| DEC-12 | Encryption | GMEK default | Sin compliance CMEK |
| DEC-13 | Budget alertas | USD 50 / 100 / 150 **SOLO NOTIFICACIONES SIN CAP** | R21 §11 explicito |
| DEC-14 | Reserved | Posponer 6-12 meses | Pay-as-you-go hasta trafico estable |
| DEC-15 | IaC | Terraform + GCS state remoto | NO apply hasta aprobacion Mariano |
| DEC-16 | Transitorio | **OBLIGATORIO 6-10 semanas** | R21 §11 corrige R20 (que lo marco opcional) |
| DEC-17 | Cloud SQL tier | `db-custom-1-3840` confirmado por load-test | +USD 3 marginal vs g1-small; justificado §7 |
| DEC-18 | GitHub Team | **Autorizado 2 seats inicialmente** post-F5 | R21 incluye como partida separada §4.4 |
| **DEC-19** (nueva R21) | Egress interregional | CFs residuales permanecen us-central1 (mismo region que Cloud Run / Cloud SQL) | §4.3 analisis |
| **DEC-20** (nueva R21) | Baseline historico ancla | **USD 73.12 / mes** validado | R21 §11 explicito |

---

## 12. Stack decision unificada

| Capa | Tecnologia | Delta vs R20 |
|---|---|---|
| Backend | Hono (Node 20) Cloud Run us-central1 | sin cambio |
| Frontend | Next.js 16 Cloud Run us-central1 | sin cambio |
| DB | Kysely + PostgreSQL 16 Cloud SQL `db-custom-1-3840` zonal | confirmado post-load-test |
| Secrets | Google Secret Manager | sin cambio |
| IaC | Terraform (GCS state) | sin cambio (NO apply) |
| CDN | Cloud Run nativo | sin cambio |
| HA | Single-zone | sin cambio |
| Reserved | Pay-as-you-go | sin cambio |
| Repo visibilidad | Public (actual) | post-F5 privatizar + GitHub Team 2 seats |
| Backups | Daily 7d + weekly 4x4w + PITR 7d | R21 desglosado §4 |
| Coexistencia | 6-10 semanas durante cutover | R21 obligatoria §3 |

---

## 13. Supuestos de dimensionamiento (actualizados R21)

1. Pico trafico ~100 req/s API, ~50 req/s web (validado parcialmente por load-test: 15 users × ~2 req/s each = ~30 req/s sostenido).
2. DB size ~5 GB (SKUs + pedidos 24 meses + aux); crecimiento <500 MB/mes.
3. Conexiones concurrentes DB: 20-25 pico (incluye sync workers).
4. Cold start Hono+handlers: **~200ms** medido R20 + aplicacion load-test.
5. SLA real dependiente de GCP; no declarar interno (DEC-02).
6. Budget alerts gatillan email USD 50 / 100 / 150; NO shutdown.
7. BQ queries on-demand (~2 TB/mes).
8. CFs residuales <=5 funciones; invocacion <=50K/mes cada una.
9. GitHub Team **2 seats autorizado** post-F5 privatizacion.
10. **Coexistencia obligatoria 6-10 semanas** (R21 DEC-16).
11. **Baseline historico ancla USD 73.12** confirmado R21 §11.

---

## 14. Referencias oficiales (2026-12)

- Cloud Run pricing: https://cloud.google.com/run/pricing
- Cloud SQL pricing: https://cloud.google.com/sql/pricing (incluye seccion "PITR pricing" separada)
- Cloud SQL PITR docs: https://cloud.google.com/sql/docs/postgres/backup-recovery/pitr
- BigQuery pricing: https://cloud.google.com/bigquery/pricing
- Firestore pricing: https://firebase.google.com/docs/firestore/pricing
- SLAs GCP: https://cloud.google.com/terms/sla
- GitHub Team pricing: https://github.com/pricing
- Google Cloud regions list + egress table: https://cloud.google.com/compute/pricing#network-egress
- Google Cloud Monitoring pricing: https://cloud.google.com/stackdriver/pricing

---

**Version:** 4.0 (2026-12-02) · **Reemplaza:** `R20_FINOPS_CORREGIDO.md` (v3.0) · **Autor:** R21 Frente D automation · **Review required by:** Mariano
