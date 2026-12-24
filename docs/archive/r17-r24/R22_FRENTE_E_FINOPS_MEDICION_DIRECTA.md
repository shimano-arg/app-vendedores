# R22 Frente E — FinOps medicion directa (Hono / Next.js / Postgres separados)

**Fecha:** 2026-12-02 · **Rama:** `r22/frente-e-finops-medicion-directa`.

## Contexto

R22 §11 critica a R20/R21: "las mediciones mezclan el generador de carga con los procesos bajo prueba". R21 Frente D reporto CPU/RSS del process client del load-test, no del server. R22 rediseña con **procesos separados** y **precios oficiales sin redondeos arbitrarios**. F5 NO-GO (§13) mantenido: proyeccion, no deploy.

## Trabajo realizado

### 1. Metodologia segregada (`R22_FINOPS_METODOLOGIA_DIRECTA.md`)

3 containers Docker aislados (Hono API, Next.js SSR, Postgres 16). Sampler `docker stats` lee cgroups por container → CPU/mem REAL por proceso. Sampler `pg_stat_activity` + `pg_stat_statements` dentro del container PG. Generador de carga en 2a maquina (fallback: proceso Node en host separado del SUT sin sampler propio). Checklist de ejecucion documentado.

**Gap declarado:** Docker Desktop no disponible en entorno del agente → medicion directa requiere ejecucion humana. Metodologia + scripts quedan listos.

### 2. Scripts (3 nuevos, sin deps)

- `modern/scripts/finops-measure-docker.ps1` — sampler cgroup 20 min x 5s. CSV con cpu_pct, mem_mb por container.
- `modern/scripts/finops-measure-pg.ps1` — sampler PG (conexiones + top 20 queries antes/despues).
- `modern/scripts/finops-analyze-r22.mjs` — agregador: avg/p50/p95/p99/peak por container + CPU attribution + hints dimensionamiento.

### 3. Reconciliacion precios oficiales (`R22_FINOPS_RECONCILIACION_v2.md`)

Precios GCP 2026-12 precision 4 decimales. Fuentes oficiales listadas.

| Bloque | USD/mes us-central1 |
|---|---|
| Cloud Run API | 3.1669 |
| Cloud Run Web | 5.5230 |
| Cloud SQL `db-custom-1-3840` + PITR + backups | 38.3630 |
| CFs (SAP 5min + auto-confirm 2min — free tier) | 0.0000 |
| BigQuery | 8.7500 |
| Firestore residual | 1.7640 |
| Infra + obs | 13.7700 |
| **SUBTOTAL sin GitHub Team** | **71.3369** |
| GitHub Team 2 seats | 8.0000 |
| **TOTAL con GitHub Team** | **79.3369** |

**Delta vs baseline USD 73.12:**
- Sin GitHub: **−$1.7831 (−2.44%)**.
- Con GitHub 2 seats: **+$6.2169 (+8.50%)**.
- Vs target USD 100: holgura **$20.66**.

Frecuencias preservadas y verificadas:
- `syncSapCatalogStockCF` cada 5 min (`functions/index.js:537`)
- `autoConfirmPendingPedidosCF` cada 2 min (`functions/index.js:2801`)

### 4. Comparacion us-central1 vs sa-east1 (`R22_FINOPS_US_VS_SP.md`)

Mismo volumen operativo:

| | us-central1 | sa-east1 | Delta |
|---|---|---|---|
| TOTAL con GitHub 2 seats | **$79.3369** | **$89.9934** | **+$10.6565 (+13.43%)** |
| Latencia p95 end-to-end BA | ~1.4 s | ~0.5 s | −0.9 s |

**Recomendacion:** us-central1 default. Habilitar sa-east1 solo si p95 cliente real > 2 s sostenido + Mariano acepta +$128/año como inversion UX.

## Entregables

- `R22_FINOPS_METODOLOGIA_DIRECTA.md`
- `R22_FINOPS_RECONCILIACION_v2.md`
- `R22_FINOPS_US_VS_SP.md`
- `R22_FRENTE_E_FINOPS_MEDICION_DIRECTA.md` (este)
- `modern/scripts/finops-measure-docker.ps1`
- `modern/scripts/finops-measure-pg.ps1`
- `modern/scripts/finops-analyze-r22.mjs`
- Copia de los 4 docs en `Desktop\RESPUESTAS\MODERNIZACION_MASTER\`.

## Restricciones respetadas

- NO `SAP_ADAPTER_ENABLED`. NO modificar `functions/core/auto-send-sap-core.js`. NO migrar funciones productivas (F5 NO-GO). NO `--admin`, `SKIP_PREPUSH`, `--no-verify`, force-push.
- Frecuencias SAP 5 min + auto-confirm 2 min preservadas en proyeccion y verificadas en codigo.
- Baseline USD 73.12 no re-abierto.
- Scripts sin dependencias nuevas.

## Gaps para ejecucion humana (Mariano)

1. Instalar Docker Desktop 24+ si no esta.
2. Agregar `shared_preload_libraries=pg_stat_statements` a `docker-compose.local.yml` + `CREATE EXTENSION`.
3. Correr `finops-measure-docker.ps1` + `finops-measure-pg.ps1` en 2 ventanas.
4. Correr load-test desde host separado apuntando a IP SUT.
5. Correr `finops-analyze-r22.mjs` para validar proyeccion vs captura real.

Al cerrar el loop con dataset real, los numeros arriba se ajustan con precision 4 decimales y se decide final `db-g1-small` vs `db-custom-1-3840`.
