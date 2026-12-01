# R19 Frente C — F8 integridad definitiva + Firestore emulator real

Base: `origin/main@3b62bb08`. Rama: `r19/frente-c-f8-integridad`.

## Objetivo

Cerrar 8 problemas identificados en R19 §6 sobre el F8 shipped en R18
Frente B (PR #1543): rollback destructivo residual, fail-closed ausente,
estado restaurado incorrecto en updates multiples, source filter faltante,
FK handling opaco, lock loss silencioso, reader memory-only, y
reconciliacion parcial.

## Cambios

1. Migracion `033_f8_before_images_source.sql`
   - Columna `source TEXT NOT NULL DEFAULT 'f8-migration'` para
     discriminar escrituras F8 vs ops comerciales que puedan convivir.
   - UNIQUE `(run_id, table_name, (pk_json::text))` garantiza una
     unica before-image por (run_id, pk). Append-only via ON CONFLICT
     DO NOTHING en el writer.
   - Idempotente (IF NOT EXISTS).

2. `f8/before-images-writer.ts` (nuevo)
   - `captureBeforeImagesAppendOnly` usa ON CONFLICT DO NOTHING.
     Multiples UPDATES del mismo run preservan la PRIMERA captura =
     estado PRE-primer-update genuino.
   - `checkBeforeImagesAvailability` retorna `ready | missing_table |
     missing_source` para fail-closed en runtime.

3. `f8/rollback-safe.ts` (nuevo)
   - FAIL-CLOSED si falta tabla o columna `source` -> lanza
     `RollbackFailClosedError`. No fallback legacy.
   - Filtra `WHERE source = 'f8-migration'`: ops comerciales NO se
     revierten.
   - `TABLES_TOPOLOGICAL_ORDER` explicito; hojas antes que padres
     evita FK violations.
   - SERIALIZABLE isolation + verificacion lock al cierre via probe
     `pg_try_advisory_lock` en otra sesion. Si lock no vive -> ROLLBACK
     + `AdvisoryLockLostError`. Sin partial commit.

4. `pg-writer.ts` refactor
   - `captureBeforeImages` delega al writer append-only.
   - `maybeCaptureBeforeImages` es FAIL-CLOSED: lanza si faltan
     migraciones (escape hatch `F8_FORCE_SKIP_BEFORE_IMAGES=1` para
     tests legacy only).
   - `rollbackByRunId` ahora llama `rollbackByRunIdSafe`.
   - `rollbackByRunIdLegacy` ELIMINADA: export stub que lanza.

5. `f8/reconciliation.ts` (nuevo)
   - `deterministicChecksum` sorts por id y hashea sha256.
   - `reconcileAll` reporta por entidad con counts + checksums +
     missing/extra ids. `failOnMismatch=true` inserta en
     `migration_quarantine` reason_code=`other` con detail/raw del
     mismatch y lanza `ReconciliationMismatchError`.
   - Nunca borra `migration_quarantine` ni `migration_log`.

6. `f8/reader-factory.ts` (nuevo)
   - `resolveReaderExtended({mode})` conmuta `memory | emulator` via
     `F8_READER` env. Reader PROD sigue en `firestore-reader.ts` (no
     autorizado para F8 contra Firestore real en R19).

7. Tests ampliados `__tests__/pg-rollback-safe.test.ts`

| Caso | Archivo | Estado |
|------|---------|--------|
| A: multiples UPDATES preservan estado inicial | pg-rollback-safe.test.ts | GREEN |
| B: op comercial con source distinto NO se revierte | pg-rollback-safe.test.ts | GREEN |
| C: topological sort borra pedido_lineas antes que pedidos | pg-rollback-safe.test.ts | GREEN |
| D: tabla DROP -> RollbackFailClosedError | pg-rollback-safe.test.ts | GREEN |
| D2: columna source faltante -> RollbackFailClosedError | pg-rollback-safe.test.ts | GREEN |
| E: lock perdido mid-run -> AdvisoryLockLostError, NO partial commit | pg-rollback-safe.test.ts | GREEN |
| E-bis: lock vivo -> rollback paso + lockHealthy=true | pg-rollback-safe.test.ts | GREEN |
| Legacy stub: rollbackByRunIdLegacy() throws | pg-rollback-safe.test.ts | GREEN |
| Default source back-compat | pg-rollback-safe.test.ts | GREEN |

8. Test nuevo `__tests__/pg-end-to-end-emulator.test.ts`
   - Modo `emulator` cuando `FIRESTORE_EMULATOR_HOST` esta seteado;
     fallback `memory` para dev local.
   - seed -> read -> write PG -> rollback -> PG vacio + emulator intacto.
   - Reconciliacion counts + checksums coinciden.
   - Reconciliacion detecta mismatch al borrar PG a mano.

9. CI workflow `.github/workflows/f8-e2e-emulator.yml` (nuevo)
   - Levanta Java 17 + firebase-tools + Firestore Emulator en
     127.0.0.1:8080, seedea fixtures sinteticos via firebase-admin
     instalado temp.
   - Corre `pg-end-to-end-emulator` + `pg-rollback-safe`.
   - Aggregator job `f8-e2e-aggregator` para ser required check
     opcional (repo-owner decide branch protection).

## Restricciones cumplidas

- NO ejecutar F8 contra Firestore prod (reader prod bloqueado, emulator
  restringido a proyecto `f8-test`).
- NO borrar `migration_quarantine` ni `migration_log`.
- Legacy rollback NO fallback: ELIMINADO (stub que lanza).
- Reader prod = Firestore real (via admin); Reader tests = Emulator o
  Memory via factory.
- Advisory lock loss = ABORT (no retry silent).

## Entrega

- Rama: `r19/frente-c-f8-integridad`.
- PR draft: a abrir con `R19 Frente C — F8 integridad definitiva +
  Firestore emulator real`.
- Required check candidato: `F8 E2E Aggregator` (no agregado a branch
  protection automaticamente).
