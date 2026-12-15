# R18 Frente B — F8 integridad: rollback seguro + lock común + reader emulator

Delta vs R17 Frente D (baseline `origin/main @ 9fd0dca8`).

## Problemas atacados

| § | Problema R17                                                     | Severidad | Estado R18  |
|---|------------------------------------------------------------------|-----------|-------------|
| 6 | Rollback destructivo: `DELETE WHERE f8_run_id` borraba registros preexistentes actualizados por la migración. | P0        | Resuelto    |
| 7 | Lock por `run_id`: dos corridas con run_ids distintos no se bloqueaban entre sí (locks diferentes). | Alta      | Resuelto    |
| 8 | Reader stub: `firestore-reader.ts` lanzaba al invocarse. Sin camino viable sin credenciales productivas. | Media     | Resuelto    |

## §6 — rollback seguro

### Antes (R17)

```sql
-- rollbackByRunId
DELETE FROM clientes WHERE f8_run_id = $run_id;
```

Un UPDATE marcaba la fila con `f8_run_id`, así que el rollback borraba
el registro preexistente (pérdida de datos).

### Ahora (R18)

Nueva migración `031_f8_before_images.sql` agrega
`migration_before_images` (append-only) con columnas:
- `id BIGSERIAL PK`
- `run_id UUID`
- `table_name TEXT`
- `pk_json JSONB`
- `before_state JSONB` — NULL si operation='insert', valor completo si 'update'.
- `operation TEXT CHECK IN ('insert','update')`
- `created_at TIMESTAMPTZ DEFAULT NOW()`

Índices:
- `(run_id, table_name, id DESC)`
- `(table_name, pk_json::text)`

Extiende `migration_quarantine.reason_code` con `'rollback_conflict'`.

### Flujo nuevo en `pg-writer.ts`

Antes de cada UPSERT:
1. `captureBeforeImages(client, {table, pkCols, rows, runId})` consulta
   `SELECT * FROM <table> WHERE pk IN (...)`.
2. Por cada row del input:
   - Si existe en PG → `INSERT INTO migration_before_images (operation='update', before_state=JSON)`.
   - Si no existe → `operation='insert', before_state=NULL`.
3. Luego ejecuta el UPSERT original.

Todo dentro de la misma transacción (atomicidad).

Helper `maybeCaptureBeforeImages()` consulta una vez si la tabla
`migration_before_images` existe (cache por `PoolClient` con
`WeakMap`); si no, es no-op (back-compat con bases sin migración 031).

### Nuevo `rollbackByRunId` (R18)

Para cada tabla con before-images del run (orden FK-safe):
1. Lee before-images (DESC id, deduplicado por pk).
2. **Optimistic lock**: si existe otro before_image con id > current
   para la misma (table, pk) y run_id ≠ current → quarantine con
   `reason_code='rollback_conflict'`, NO sobrescribe.
3. Si `operation='insert'` → DELETE la fila (si existe). FK violation
   captura → quarantine.
4. Si `operation='update'` → UPDATE restaurando `before_state`
   (serializa objetos JSONB). Error → quarantine.
5. Commit; luego `flushQuarantine` en transacción separada.

### Tests R18 §6

`__tests__/pg-rollback-safe.test.ts` — 6 tests PASS:
- migración 031 crea tabla.
- captura before-image en UPDATE.
- captura before-image en INSERT (`before_state=NULL`).
- **R18 §6 pasos 1-6**: A preexistente → UPDATE por mig → modificación
  post-mig → rollback → **A preservado, B eliminado, rollback_conflict en quarantine**.
- rollback de insert simple sin FK huérfanos.
- rollback de UPDATE restaura `before_state`.

## §7 — lock común por dominio

### Antes (R17)

```ts
function runIdToLockKey(runId: string): string {
  const hex = runId.replace(/-/g, '').slice(0, 15);
  return BigInt('0x' + hex).toString();
}
// pg_try_advisory_lock(hashtext(runId))
```

Dos run_ids diferentes = dos locks diferentes = **no bloquea**
concurrencia.

### Ahora (R18)

```ts
// Key constante por dominio:
async function computeDomainLockKey(client: PoolClient): Promise<string> {
  const { rows } = await client.query("SELECT hashtext('f8-migration')::bigint::text AS k");
  return rows[0].k;
}
```

- `pg_try_advisory_lock` es session-scoped. La implementación nueva
  mantiene un `PoolClient` dedicado por run (`RunLockHandle`) hasta
  que se llame al release, evitando que el pool reutilice la conexión
  y pierda el lock.
- Si la conexión muere sin release, el lock se libera automáticamente
  al cerrar la sesión PG (comportamiento default).
- API legacy (`tryAcquireRunLock`, `releaseRunLock`) preservada; usa
  un `Map` interno de handles por `run_id`.

### Tests R18 §7

`__tests__/pg-lock-common.test.ts` — 5 tests PASS:
- runA adquiere → runB (otro UUID) **BLOCKED** → runA libera → runB
  adquiere.
- API legacy (backwards-compat) usa el lock de dominio.
- release sin acquire = no-op idempotente.
- segundo acquire sobre el mismo runId falla.
- cleanup auto-libera si el client muere (polling para detectar).

## §8 — reader Firestore emulator

### Antes (R17)

`src/firestore-reader.ts` `createFirestoreReader()` lanzaba con
mensaje de instalación. `createEmulatorReader()` idem (no bindeado).

### Ahora (R18)

Nuevo archivo `src/firestore-reader-emulator.ts`:
- `createEmulatorReaderExtended(options)` carga `firebase-admin`
  **dinámicamente** (`await import('firebase-admin').catch(() => null)`).
  No se agrega como dep fuerte para no obligar nativas en CI.
- Requiere **solo** `FIRESTORE_EMULATOR_HOST` + `GCLOUD_PROJECT`.
  No service account, no ADC, no credenciales permanentes (R18).
- API extendida: `listCollection`, `getDoc`, `listSubcollections`
  (para visits/{id}/photos, pedidos/{id}/lines).
- `makeMemoryReaderExtended(data)` para tests sin emulator.
- `loadFirestoreSeedFixtures(dir)` carga `.json` con shape
  `{collection, docs: [{id, ..., _subcollections?}]}`.

Fixtures sintéticos en `fixtures/firestore-seed/`:
- `pedidos.json` — 2 docs, uno con `_subcollections.lines`, otro con
  `lines[]` embedded (verifica que ambos shapes coexistan).
- `visits.json` — 2 docs, uno con `photos[]` embedded, otro con
  `_subcollections.photos` (igual ambos shapes).
- `clientes.json` — 2 docs planos.

### Shape finding

Documentado en `R18_F8_SHAPE_REAL.md`:
- `pedidos.lines` soporta embedded y subcollection (ambos coexisten).
- `visits.photos` soporta embedded y subcollection.
- 11 colecciones restantes planas (arrays embedded pero sin
  subcolecciones observadas).

### Tests R18 §8

`__tests__/emulator-reader.test.ts` — 6 tests PASS (sin requerir
emulator corriendo):
- carga 3 colecciones + subcolecciones desde fixtures.
- lista subcoleccion `visits/{id}/photos` (shape nuevo).
- lista `photos[]` embedded (shape viejo).
- getDoc null + getDoc hit.
- pedidos shape mezclado coexiste.

Para activar emulator real (opt-in, sin credenciales productivas):

```bash
pnpm add firebase-admin
firebase emulators:exec --only firestore --project=shimano-sim \
  --import=./fixtures/firestore-seed \
  "FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 pnpm --filter @shimano/db-f8-migrate test"
```

## Evidencia tests

```
Test Files  13 passed (13)
     Tests  68 passed (68)
```

Delta vs R17: **+17 tests nuevos** (+ 51 baseline conservados).

- `pg-rollback-safe.test.ts` — 6 tests.
- `pg-lock-common.test.ts` — 5 tests.
- `emulator-reader.test.ts` — 6 tests.

Typecheck: PASS (`tsc --noEmit` sin errores).

## Entregables

| Entregable                                      | Archivo                                                                 |
|-------------------------------------------------|-------------------------------------------------------------------------|
| Migración 031 before-images                     | `modern/packages/db/migrations/031_f8_before_images.sql`               |
| `pg-writer.ts` refactor before-images + lock    | `modern/packages/db/migrations/f8-migrate/src/pg-writer.ts`            |
| Reader emulator                                 | `modern/packages/db/migrations/f8-migrate/src/firestore-reader-emulator.ts` |
| Fixtures firestore-seed                         | `modern/packages/db/migrations/f8-migrate/fixtures/firestore-seed/*.json` |
| Tests rollback seguro                           | `modern/packages/db/migrations/f8-migrate/__tests__/pg-rollback-safe.test.ts` |
| Tests lock común                                | `modern/packages/db/migrations/f8-migrate/__tests__/pg-lock-common.test.ts`  |
| Tests reader emulator                           | `modern/packages/db/migrations/f8-migrate/__tests__/emulator-reader.test.ts` |
| Shape finding doc                               | `R18_F8_SHAPE_REAL.md`                                                  |
| Este reporte                                    | `R18_F8_INTEGRIDAD_REPORT.md`                                           |

## Restricciones R18 — cumplimiento

- **NO migrar datos productivos**: solo fixtures sintéticos usados.
- **NO acceder a Firestore productivo**: emulator reader opt-in;
  `createFirestoreReader()` admin SDK sigue bloqueado.
- **NO crear credenciales permanentes**: emulator reader usa
  `FIRESTORE_EMULATOR_HOST` + `GCLOUD_PROJECT`; sin service account.
- **NO bindings IAM productivos**: sin cambios en IAM.
- **Emulator solo con datos sintéticos**: fixtures con prefijos
  `CARD-9xxx`, `VEND-SIM-xx`, `PED-SYN-xxx`, `VIS-SYN-xxx`.

## Compat retro

- Tablas sin `migration_before_images` (migración 031 no aplicada):
  `rollbackByRunId` cae a `rollbackByRunIdLegacy` (comportamiento R17,
  con warning en el log).
- API `tryAcquireRunLock(pool, runId) / releaseRunLock(pool, runId)`
  mantenida; internamente usan el lock de dominio.
- Writers con firma anterior siguen funcionando (`runId` opcional o
  defaulted en writers Bloque C donde R17 no lo pasaba).
