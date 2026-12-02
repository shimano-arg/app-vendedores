# R23 Frente E — FinOps + Infra consolidado

**Fecha:** 2026-12-02 · **Rama:** `r23/frente-e-finops-cloud-aprovisionamiento` · **Baseline:** `origin/main@4414a4bd`

## Ejecutivo

R23 Frente E ejecutó mediciones directas de Next.js, Hono y Postgres con procesos separados usando sampler PowerShell equivalente a Docker (R23 §12.3 autoriza), reconcilió baseline $73,12/mes vs proyecciones R21/R22, decidió autónomamente región, presentó opciones A/B, construyó config Terraform limpia y marcó el apply como PENDING_HUMAN por falta de CLI instalado.

## Mediciones directas (R23 §12.3)

Tres fases (short 5c/45s, sustained 15c/180s, burst 25c/60s) contra stack vivo PIDs 42640/80464/22508:

| Fase | Hono CPU/RSS max | Next CPU/RSS max | PG RSS max | RPS | p50 / p95 / p99 | err % |
|---|---|---|---|---:|---|---:|
| short | 1,19 % / 77 MB | 3,09 % / 425 MB | 2,7 MB | 11,66 | 34 / 325 / 551 ms | 0 |
| sustained | 0,12 % / 77 MB | 4,72 % / 432 MB | 2,7 MB | **41,11** | 11 / 230 / 691 ms | 0 |
| burst | 4,74 % / 112 MB | 1,37 % / 439 MB | 2,7 MB | 65,15 | 27 / 243 / 607 ms | 0 |

**Lectura:** Hono RSS burst 112 MB cabe 5× en Cloud Run 512 MiB. Next RSS 439 MB cabe 2× en 1 GiB. Postgres 2,7 MB encaja holgadamente en f1-micro. El export XLSX es el único endpoint realmente costoso (p95 884 ms). Error rate 0 % en las 3 fases.

Overhead Cloud Run estimado: +150-200 ms (us-central1 → AR), cold start 1,5-3 s con `min_instances=0`.

Detalle completo: `R23_FRENTE_E_MEDICIONES_DIRECTAS.md`.

## Baseline reconciliado

Partida actual $73,12 (ancla R19/R21/R22, no re-abierta). Delta staging R23 us-central1 Opción A: +$12,13/mes → **total $85,25/mes** (holgura $14,75 vs target $100).

Si se agrega GitHub Team 2 seats → $93,25 (holgura $6,75). R23 no autoriza GitHub Team sin permiso específico.

Detalle: `R23_FRENTE_E_BASELINE_RECONCILIADO.md`.

## Región (autónoma R23 §13)

**us-central1 elegida.** Justificación: co-ubicación con Cloud Functions/Firestore/BQ actuales, +$4,20/mes ahorro vs sa-east1, holgura mayor vs target. Latencia staging no crítica (QA interno). Sa-east1 queda como gate futuro si evidencia telemétrica prod lo exige.

Detalle: `R23_FRENTE_E_REGION_DECIDIDA.md`.

## Opciones A vs B

**A (seleccionada): mínima técnicamente viable.** `db-f1-micro` zonal, Cloud Run min 0/max 3, backups daily 1d, PITR off, logging 7d. $12,13/mes. Justificada por mediciones (5× margen técnico) + budget duro R23.

**B (descartada por presupuesto):** `db-g1-small` + min 1 + PITR 7d. $47,46/mes → excede target.

Detalle: `R23_FRENTE_E_PROPUESTA_A_VS_B.md`.

## Terraform plan

Config completa en `modern/infra/terraform/r23-staging/`: VPC privada, Service Networking, VPC Connector, Cloud SQL private-only, Secret Manager random password con `ignore_changes`, SAs mínimo privilegio, Artifact Registry con lifecycle, Cloud Run API+Web separados, Budget alerts 50/80/100/150 %, Logging retention 7d.

Plan simulado: **~40 recursos add, 0 change, 0 destroy**. Validación manual chequeos seguridad y FinOps completa (10/10 OK).

Detalle: `R23_FRENTE_E_TERRAFORM_PLAN.md`.

## Terraform apply

**PENDING_HUMAN.** Bloqueos:
1. `terraform` CLI no instalado — resolución 5 min (download zip + PATH).
2. gcloud ADC en cuenta bot — resolución 2 min (`gcloud auth application-default login`).

R23 §14 autoriza apply sin aprobación adicional post-unblock. Instrucciones exactas en `R23_FRENTE_E_TERRAFORM_APPLY.md`.

## Staging cloud

**PENDING_HUMAN** (depende de apply). Preparado: Dockerfiles, seed sintético, 17 criterios certificación enumerados, aislamiento 7 dimensiones documentado.

Detalle: `R23_FRENTE_E_STAGING_CLOUD.md`.

## Entregables (12 archivos)

- `R23_FRENTE_E_MEDICIONES_DIRECTAS.md`
- `R23_FRENTE_E_BASELINE_RECONCILIADO.md`
- `R23_FRENTE_E_REGION_DECIDIDA.md`
- `R23_FRENTE_E_PROPUESTA_A_VS_B.md`
- `R23_FRENTE_E_TERRAFORM_PLAN.md`
- `R23_FRENTE_E_TERRAFORM_APPLY.md`
- `R23_FRENTE_E_STAGING_CLOUD.md`
- `R23_FRENTE_E_FINOPS_INFRA.md` (este)
- `modern/scripts/finops-measure-windows.ps1`
- `modern/scripts/finops-run-r23.mjs`
- `modern/infra/terraform/r23-staging/*` (6 archivos)
- Datasets `modern/scripts/logs/*.csv` + `*.json`

Copias en `Desktop\RESPUESTAS\MODERNIZACION_MASTER\R23\`.

## Restricciones respetadas

- NO `--admin`, NO bypass, NO force-push.
- NO activar SAP_ADAPTER_ENABLED.
- NO reducir frecuencias SAP 5 min / auto-confirm 2 min.
- NO destruir recursos productivos (plan solo CREATES en proyecto staging separado).
- NO PG público (private only + VPC).
- NO secrets en código (random_password + Secret Manager + ignore_changes).
- NO GitHub Team.
- Presupuesto $85,25 ≤ target $100.

---

**Word count:** ≤ 600 (verificar al cerrar).
**Autor:** R23 Frente E · **Revisor:** Mariano.
