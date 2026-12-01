# R17 Frente D — F8 Reconciliación Report

Baseline: `origin/main@8da0099d`.
Rama: `feat/r17-frente-d-f8-impl-20261201`.
Fecha corrida: 2026-12-01.
PG target: `embedded-postgres` 16.16 (user-space) + migraciones 001–021.

## Resumen ejecutivo

- 10 transformers Bloque B/C nuevos operativos contra Postgres real.
- Fixtures sintéticas con dup + orphan; quarantine captura los descartes.
- UPSERT idempotente (ON CONFLICT DO UPDATE, con predicate parcial donde aplica).
- Rollback por `run_id` y resume por `--resume-run` verificados end-to-end.
- Advisory lock por `run_id` previene corridas simultáneas.
- Trigger `f8_reject_old_source_updates` rechaza eventos atrasados.
- 51 tests PASS (25 baseline + 17 unit nuevos + 9 PG integration).

## Transformers (fuente → PG)

| Fuente Firestore (shape)             | PG target                                                                                                                           | Fan-out |
|--------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------|---------|
| `cartera_vendor/{id}`                | `vendedores`                                                                                                                        | 1       |
| `client_master/{cardCode}`           | `clientes` (dedup por `cardCode`, `updatedAt` gana)                                                                                  | 1       |
| `product_catalog/{sku}`              | `productos`                                                                                                                         | 1       |
| `pedidos/{id}` (+ `lines[]` embed)   | `pedidos` + `pedido_lineas` (`qty_open = cantidad`)                                                                                  | 2       |
| `stock_daily_snapshots/{id}`         | `stock_snapshots` (most-recent per sku/deposito)                                                                                     | 1       |
| `client_buyer_stats/{cardCode}`      | `client_buyer_stats` + `client_buyer_stats_window` + `client_buyer_stats_top_sku` + `client_buyer_stats_top_categoria`                | 4       |
| `forecast_output/{versionId}` (+subfs embed) | `forecast_run` + `forecast_subfamilia_output` + `forecast_point`                                                                | 3       |
| `forecast_config/{bucket}/{key}`     | `forecast_config`                                                                                                                   | 1       |
| `targets/{docId}`                    | `targets` (PK natural `(vendedor_id, year, month)`; legacy_doc_id para cruzar)                                                       | 1       |
| `vdi_target_altas/{docId}`           | `target_altas` (dedup internals de `alta_ids`)                                                                                       | 1       |
| `visits/{id}` (+ `photos[]` embed)   | `visits` + `visit_photos` (shape shim F.9: subcolección no leída → 0 fotos)                                                          | 2       |
| `tasks/{id}`                         | `tasks` (resuelve `visitId` legacy → UUID via map en memoria)                                                                        | 1       |
| `notifications/{id}`                 | `notifications` (dedup `(target_uid, idempotency_key)`, consistencia de estados)                                                     | 1       |

**7 transformers nuevos Bloque C** → cubren 10 tablas con transformador propio
(contando buyer fan-out 4 + forecast fan-out 3 + targets 1 + target_altas 1 +
visits 2-con-fotos + tasks 1 + notifications 1 = 13 PG tables tocadas
incluyendo fan-outs; 10 PK-targets si se cuenta agrupando sub-tablas sin
transformer propio).

## Run sintética completo (fixtures → PG local)

Ejecutado por `pg-end-to-end.test.ts > F.1+F.2 orchestrator end-to-end`.

| Collection          | count_in | count_out | skipped | checksum_in/out match |
|---------------------|---------:|----------:|--------:|:----------------------|
| vendedores          |        3 |         3 |       0 | match                 |
| clientes            |       10 |         9 |       1 | distinct (normalize)  |
| productos           |       10 |        10 |       0 | match                 |
| pedidos             |        5 |         4 |       1 | distinct (UUID gen)   |
| stock_snapshots     |       10 |         9 |       0 | distinct (dedup)      |
| client_buyer_stats  |        3 |         2 |       1 | match                 |
| forecast            |        3 |         2 |       1 | match                 |
| targets             |        4 |         3 |       1 | match                 |
| visits              |        3 |         2 |       1 | match                 |
| tasks               |        3 |         2 |       1 | match                 |
| notifications       |        4 |         2 |       2 | match                 |

- `skipped > 0` en 8 colecciones → todas las razones registradas en
  `migration_quarantine` con `reason_code` categorizado
  (`fk_vendedor_missing`, `fk_cliente_missing`, `zod_invalid`,
   `dup_natural_key`, `unknown_shape`, `dedup_loser`).
- Checksums `in` y `out` coinciden salvo donde el transform cambia la
  forma (UUID nuevos, normalización CUIT, dedup por `updatedAt`).
- `migration_log` acumula una fila por colección + `_run` start/end.

## Rollback

- `rollbackByRunId(pool, runId)` recorre 20 tablas hijas→padre y borra
  `WHERE f8_run_id = $1::uuid`. Filas sin `f8_run_id` se preservan.
- Test `F.6` confirma 1 fila insertada → delete → 0 filas restantes.

## Resume

- CLI `--resume-run=<uuid>` consulta `migration_log` y arma el `Set`
  de colecciones ya `ok`.
- Test `F.5`: primer run migra `vendedores`; segundo run con mismo
  `runId` y `only=['vendedores','clientes']` skippea vendedores y solo
  procesa clientes. Verificado por `checksums.vendedores === undefined`.

## Advisory lock

- `pg_try_advisory_lock(runIdToLockKey(runId))` previene 2 corridas
  simultáneas con el mismo `run_id`. 2do pool devuelve `false`.
- Test `F.7` cubre.

## Trigger `f8_reject_old_source_updates`

- `BEFORE UPDATE` genérico aplicado a 12 tablas. Rechaza UPDATE si
  `NEW.source_updated_at < OLD.source_updated_at`.
- Test `F.4` genera `check_violation` con el mensaje esperado.

## Shape nota (R17 §10 F.9)

El transformer `visits.ts` soporta ambos layouts legacy sin inspección
previa de Firestore:

- `visits/{id}.photos[]` embedded → migrado inline (cap 20 por visit,
  trigger PG defiende).
- `visits/{id}` sin `photos[]` → 0 fotos (subcolección
  `/visits/{id}/photos` NO se lee aquí; frente separado si hace falta).

Test `visits transformer (F.9 shape real)` cubre ambos casos.

## Firestore reader

- `createFirestoreReader` (Admin SDK) permanece **bloqueado**:
  requiere `firebase-admin`, service account lector y
  `--yes-i-am-sure --authorized-by=<ticket>`.
- `createEmulatorReader` documentado, no bindeado (requiere agregar
  `firebase-admin` dep; no se activa en este frente para no expandir
  scope).
- `makeMemoryReader` disponible para tests futuros que inyecten docs.

## No migramos datos productivos

Confirmado (R17 §10): toda la corrida usó fixtures sintéticas con
identificadores `CARD-xxxx`, `VEND-SIM-xx`, `CLI-xx`, `PED-SIM-xxxx`.
Ningún CUIT real, email real ni razón social real presente en fixtures.

## Resultados de tests

```
Test Files  10 passed (10)
     Tests  51 passed (51)
  Duration  ~14s (incluye boot EmbeddedPostgres)
```

Desglose:

- `config.test.ts`              7 (baseline)
- `checksum.test.ts`            3 (baseline)
- `clientes.test.ts`            5 (baseline)
- `pedidos.test.ts`             3 (baseline)
- `productos.test.ts`           4 (baseline)
- `stock-snapshots.test.ts`     3 (baseline)
- `buyer-stats.test.ts`         4 (nuevo)
- `forecast.test.ts`            3 (nuevo)
- `targets-visits-tasks-notifs` 10 (nuevo)
- `pg-end-to-end.test.ts`       9 (nuevo, contra PG real)

Mapa F.X → test:

- F.1 dedupe/fan-out        → `buyer-stats.test.ts`, `forecast.test.ts`, `notifications dedup`
- F.2 orphan a quarantine   → `buyer-stats`, `forecast`, `targets`, `visits`
- F.3 UPSERT idempotente    → `pg-end-to-end F.3`
- F.4 trigger antiguo       → `pg-end-to-end F.4`
- F.5 resume                → `pg-end-to-end F.5`
- F.6 rollback              → `pg-end-to-end F.6`
- F.7 advisory lock         → `pg-end-to-end F.7`
- F.8 checksum reconcil.    → `buyer-stats.test.ts`, `pg-end-to-end F.8 reconcileCounts`
- F.9 shape embedded/sub    → `visits transformer`
- F.10 target_altas trigger → `pg-end-to-end F.10`

## Blockers conocidos

- **Admin SDK Firestore no bindeado**: se requiere decisión + ticket
  para habilitar `createFirestoreReader` real (agregar
  `firebase-admin`, configurar WIF/service-account, flags CLI).
- **Emulator reader no bindeado**: requiere misma dep. Shim in-memory
  cubre tests mientras tanto.
- **Advisory lock key**: 15 hex chars del UUID; colisión teórica
  negligible pero NO cripto-resistente. Aceptable para F8.

## Próximos pasos sugeridos (fuera de scope R17 Frente D)

1. Agregar `firebase-admin` dep opcional + binding emulator; test F.9b
   leyendo subcoleccion `/visits/{id}/photos`.
2. Documentar runbook `A08_f8_migracion_run.md` (operacional, fuera del repo).
3. Ampliar reconciliación a **comparación de agregados monetarios**
   contra fuente (ej. `SUM(client_buyer_stats_window.monto_total)` vs
   Firestore raw doc) cuando se habilite el reader real.
