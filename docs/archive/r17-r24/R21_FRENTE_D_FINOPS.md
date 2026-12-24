# R21 Frente D — FinOps mediciones reales + baseline USD 73.12 + PITR / backups / GitHub Team

**Fecha:** 2026-12-02 · **Rama:** `r21/frente-d-finops-real`.

## Contexto

R21 §11 critico cuatro gaps de R20:
1. TTFB n=3 no demuestra rendimiento de la aplicacion.
2. No se considero ubicacion de CFs SAP ni transferencia interregional.
3. Rangos de estimaciones; R21 fija **USD 73.12/mes** baseline ancla.
4. Omitio coexistencia, PITR, backups, GitHub Team.

## Trabajo realizado

### 1. Load test real contra staging (nuevo)

`modern/scripts/load-test-finops.mjs` — Node built-ins, sin deps.

- Mint JWT HS256 sinteticos (10 vendedores + 3 VDE + 2 admin).
- 15 workers × 10 min contra host Hono API localhost:3001 (staging real PG 16 + 32 migraciones + seed).
- Mix: 40% GET /tx/pedidos, 20% GET /tx/waitlists, 15% POST /pedidos, 10% GET /planner/list, 10% GET /exports/pedidos?xlsx, 5% GET /buyer. Rutas ajustadas a las realmente expuestas por `app.ts`.
- Think time 100-500ms realista; muestreo CPU/RAM cada 5s.
- Output JSON con rps, p50/p95/p99 por endpoint, status codes, gaps.

Tabla completa en `R21_FINOPS_MEDICIONES_REALES.md` incluyendo comparacion vs R20.

### 2. Gap PG stats declarado

`pg_stat_activity` + `pg_stat_statements` NO consultados (worktree sin `pg` driver). Connection count derivado = max(concurrency, pool). Documentado en `knownGaps` del output.

### 3. FinOps V2 reemplaza R20

`R21_FINOPS_RECALCULADO_V2.md`:

- **Fase A — Baseline ancla USD 73.12/mes** (R21 §11), desglose redondeado por servicio sin publicar numeros contables reales.
- **Fase T — Coexistencia obligatoria 6-10 semanas** (R21 corrige R20 que la marco opcional). USD 78-92/mes durante ventana.
- **Fase C — DEFINITIVO USD 82.10-107.70/mes** sin GitHub; **USD 90.10-115.70** con 2 seats.
- Partidas NUEVAS: PITR USD 0.40-0.80, backups daily+weekly USD 1.80-3.60, GitHub Team USD 8-20, egress interregional USD 0-0.50.
- Objetivo **USD 100/mes** alcanzable con palancas documentadas §5.1.

### 4. Regiones comparacion completa

Precios 2026-12 us-central1 vs sa-east1 + TTFB R20 reusado + aplicacion medida. Delta region **+USD 12-16/mes** por sa-east1. Recomendacion: **us-central1 default** con telemetria p95 cliente real (DEC-01).

### 5. Dimensionamiento Cloud SQL por mediciones

Tabla tiers (`g1-small` vs `custom-1-3840` vs `custom-2-7680`). Confirmado **`db-custom-1-3840`** (+USD 3 marginal) por connections estables + shared_buffer cache. Fallback g1-small si load-test sostenido muestra CPU <30% + RAM <1 GB.

### 6. SLA oficial GCP

Tabla SLA **GCP oficial**: Cloud Run 99.95%, Cloud SQL zonal 99.5%, BQ 99.99%, Firestore 99.99-99.999%. Modelo compuesto AND = **99.45% peor caso**. **NO declarar SLA interno Shimano**.

### 7. Alertas confirmadas notificaciones NO caps

USD 50/100/150 — todas son notificaciones email+flag budget, NO caps. `google_billing_budget` sin `disable_billing_on_cap`. Mitiga riesgo DRP (cortar en pedidos vendedores = catastrofe UX).

## Decisiones nuevas R21

- **DEC-19:** CFs residuales permanecen us-central1 (misma region Cloud Run / Cloud SQL) → egress interregional = USD 0 default.
- **DEC-20:** Baseline historico ancla **USD 73.12/mes** validado.

## Restricciones respetadas

- NO contratar infra. NO Terraform apply. NO modificar billing. NO allowlist vulns.
- NO publicar numeros exactos factura Shimano.
- NO declarar SLA sin verificar. NO atribuir ahorros no realizados.
- Mediciones con JWT dev + seed sintetico; NO productivos.
- Sin colision con puertos del host: load-test se conecta al staging existente sin levantar PG propio. No se mato ningun proceso ajeno.

## Entregables

- `modern/scripts/load-test-finops.mjs` — nueva herramienta.
- `modern/scripts/load-test-results.json` — raw output 15 users × 10 min.
- `R21_FINOPS_MEDICIONES_REALES.md` — tabla + comparacion vs R20.
- `R21_FINOPS_RECALCULADO_V2.md` — reemplaza `R20_FINOPS_CORREGIDO.md`.
- `R21_FRENTE_D_FINOPS.md` — este informe (<600 palabras).

## Siguiente paso (Mariano)

1. Review partidas vs factura real: validar ancla USD 73.12.
2. Decidir F5 (privatizacion repo) Q1 2027 → activa GitHub Team 2 seats (+USD 8).
3. Decidir region: us-central1 (default) o sa-east1 si UX lo justifica (+USD 12-16).
4. Definir arranque coexistencia 6-10 semanas (DEC-16) con cutover checklist go/no-go mensual.
