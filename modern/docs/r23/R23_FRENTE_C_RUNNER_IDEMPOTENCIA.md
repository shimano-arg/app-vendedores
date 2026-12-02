# R23 Frente C — Runner idempotencia + transaccionalidad + checksum drift

**Fecha:** 2026-12-02
**Scope:** R23 §7.2 — ejecución real desde cero sobre PG disposable 5436.

## DB disposable (NO staging)

- PG 16.16 en `127.0.0.1:5436`
- Datadir: `C:/tmp-r23b` (fuera del árbol git, sin espacios para evitar bug Windows initdb)
- DB name: `shimano_r23_test`
- Credenciales: locales únicamente, usadas sólo para esta DB desechable.
- **NUNCA se tocó el PG 5432 (staging local) ni el cloud-sql-proxy 5433 (staging Cloud SQL)**.

## Protección cross-DB

El helper `packages/db/__tests__/db-setup.ts` (R22 Frente D) expone `assertTestDatabaseSafety` con 5 capas acumulativas. Verificado inline en los tests:

1. `TEST_DB_AUTHORIZED=1` opt-in explícito.
2. `NODE_ENV in ('test','development')`.
3. `DATABASE_URL` matchea pattern whitelist positivo (`shimano_test`, `shimano_f8_test`, `f8_*` — pattern default) o custom `TEST_DATABASE_URL_PATTERN`.
4. `EXPECTED_TEST_DB_NAME` opcional pin exacto.
5. Guard cloud-prod negativa (`.run.app|.gcp.|.amazonaws.|cloudsql|.azure.|.googleapis.com`).

Para `shimano_r23_test` se usó `TEST_DATABASE_URL_PATTERN` custom:

```
^postgres://postgres:[^@]*@127\.0\.0\.1:5436/shimano_r23_test$
```

El pattern default **NO** matchea `shimano_r23_test`; sin override explícito, la protección aborta. Positivo.

## Migración desde cero

```
POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5436 POSTGRES_DB=shimano_r23_test \
  pnpm --filter @shimano/db run migrate
```

### Resultado (33/33)

```
[migrate] server: PostgreSQL 16.16, compiled by Visual C++ build 1944, 64-bit
[migrate] encoding=UTF8 datcollate=C datctype=C
[migrate] applied 001_init.sql
[migrate] applied 002_seed_dev.sql
[migrate] applied 003_productos.sql
[migrate] applied 004_f8_legacy_ids.sql      # Primera 004 (lexicográfico)
[migrate] applied 004_users.sql              # Segunda 004
[migrate] applied 009_pedidos_r14.sql
...
[migrate] applied 036_pedido_lineas_fifo.sql
[migrate] applied 038_f8_before_images_post_write_checksum.sql
[migrate] done
```

**33 migraciones aplicadas correctamente en orden lexicográfico, sin errores.**

## Idempotencia (2do run)

```
[migrate] skip 001_init.sql (already applied)
[migrate] skip 002_seed_dev.sql (already applied)
...
[migrate] skip 038_f8_before_images_post_write_checksum.sql (already applied)
[migrate] done
```

**Todas 33 migraciones son skipped. Idempotencia 100%.**

## Transaccionalidad (fallo intermedio)

Test sintético `test2_transactionalRollback`:

```
BEGIN
  CREATE TABLE r23_tx_test (id INT)
  INSERT INTO r23_tx_test VALUES (1)
  SELECT 1/0                    -- ERROR: division by zero
ROLLBACK

SELECT ... information_schema.tables WHERE table_name='r23_tx_test'
→ 0 rows                         -- tabla no persistió
```

**Verificado:** el helper `applyMigration` del runner (`packages/db/src/migrate.ts:66-80`) envuelve cada migración en `BEGIN...COMMIT` y hace `ROLLBACK` + rethrow ante error. El `_migrations` tracking **no se actualiza** si la TX revirtió — próxima ejecución reintenta esa migración.

```typescript
async function applyMigration(pool: Pool, name: string, sql: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('INSERT INTO _migrations(name) VALUES ($1)', [name]);
    await client.query('COMMIT');
    console.log(`[migrate] applied ${name}`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
```

## Checksum drift (NO detectado — riesgo conocido)

El runner identifica migraciones por **nombre completo** (PK `_migrations.name`), NO por hash. Si una migración ya aplicada se modifica en disco, el runner la salta silenciosamente.

Verificado:

```
SELECT column_name, data_type FROM information_schema.columns
WHERE table_name='_migrations' ORDER BY ordinal_position;

[{name,text}, {applied_at,timestamp with time zone}]
```

**No hay columna `checksum`.** Esto es una limitación de diseño documentada:

- R19/R20/R22 preferían SQL puro y runner minimal sobre dbmate/node-pg-migrate.
- El drift lo detectaría por otras vías: CI que corre `pnpm migrate` desde cero contra DB nueva + tests de assertions estructurales.

**Mitigación recomendada (fuera de scope R23):**

Agregar en una futura migración (no toca las aplicadas):

```sql
ALTER TABLE _migrations ADD COLUMN sha256 TEXT;
```

Y actualizar `migrate.ts` para computar `createHash('sha256').update(sql).digest('hex')` comparándolo contra el valor almacenado; si drift → abortar.

Esto NO se implementa en R23 Frente C por restricción §12: "no modificar migraciones históricas aplicadas". Se escala como ítem R24.

## CHECK constraints R22 enforcement (verificado)

Test sintético inserta 3 casos en `migration_before_images`:

| Caso | Expectativa | Resultado |
|------|-------------|-----------|
| op=insert, pre=NULL | aceptado | OK |
| op=delete, post=NOT NULL | **rechazado** (coherence) | OK (constraint `mbi_r22_operation_coherence`) |
| op=update, pre=NULL | **rechazado** (coherence) | OK (constraint `mbi_r22_operation_coherence`) |

CHECK constraint R22 §6 enforcea el shape correcto.

## Veredicto

- **Ejecución desde cero**: 33/33 migraciones aplicadas sin error.
- **Idempotencia**: 2do run skipea las 33. 100%.
- **Transaccionalidad**: fallo mid-migration genera ROLLBACK atómico.
- **Checksum drift**: NO detectado. Limitación de diseño documentada. Mitigación futura escalada.
- **CHECK R22**: enforced en PG (3/3 casos test pasan).

**Protección anti-prod**: `assertTestDatabaseSafety` (R22 Frente D) impide DROP/setup sobre bases no autorizadas. Pattern URL custom requerido para R23.
