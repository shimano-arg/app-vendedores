/**
 * Real PG writer via pg.Pool. Kysely NO es estrictamente necesario aqui
 * (usamos SQL parametrizado directo porque el dialecto UPSERT es todo
 * ON CONFLICT-pgonly). Esto reduce la superficie de bugs.
 *
 * Features R17 §10:
 *   - UPSERT idempotente con ON CONFLICT DO UPDATE.
 *   - Guard: no sobreescribir si new.source_updated_at < existing (trigger PG).
 *   - Advisory lock por run_id (pg_try_advisory_lock).
 *   - Rollback por run_id (delete WHERE f8_run_id=$1).
 *   - Resume: migration_log + skip collections 'ok'.
 *   - Quarantine flush a migration_quarantine.
 *   - Reconciliacion: count + checksum post-run.
 */

import type { Pool, PoolClient } from 'pg';
import type { LogEntry } from './logger.js';
import type { QuarantineRow } from './quarantine.js';
import type { VendedorPg } from './collections/vendedores.js';
import type { ClientePg } from './collections/clientes.js';
import type { ProductoPg } from './collections/productos.js';
import type { PedidoPg, PedidoLineaPg } from './collections/pedidos.js';
import type { StockSnapshotPg } from './collections/stock-snapshots.js';
import type {
  BuyerStatsPg,
  BuyerWindowPg,
  BuyerTopSkuPg,
  BuyerTopCategoriaPg,
} from './collections/buyer-stats.js';
import type {
  ForecastRunPg,
  ForecastSubfamiliaPg,
  ForecastPointPg,
  ForecastConfigPg,
} from './collections/forecast.js';
import type { TargetPg, TargetAltasPg } from './collections/targets.js';
import type { VisitPg, VisitPhotoPg } from './collections/visits.js';
import type { TaskPg } from './collections/tasks.js';
import type { NotificationPg } from './collections/notifications.js';

// ------------------------------------------------------------
// Advisory lock — R18 §7 lock comun por dominio
// ------------------------------------------------------------

/**
 * R17: lock por run_id permitia que 2 corridas distintas (con run_ids
 * distintos) adquirieran locks distintos y corrieran en paralelo
 * sobre las mismas tablas destino — concurrencia NO bloqueada.
 *
 * R18 §7: key constante por dominio ('f8-migration'). Dos corridas
 * concurrentes compiten por la misma key y la segunda se bloquea.
 *
 * Nota: pg_try_advisory_lock es SESSION-scoped. Debemos mantener la
 * misma conexion (PoolClient) viva durante toda la operacion. Si la
 * conexion se devuelve al pool antes del release, el lock se libera
 * automaticamente en el cleanup del cliente.
 */
const F8_LOCK_DOMAIN_KEY = BigInt(
  // hashtext('f8-migration') precomputado offline y validado en runtime
  // via pg_catalog.hashtext si la key constante difiere. Lo recomputamos
  // en runtime para no depender de un hash externo.
  // Se setea en runtime (lazy); placeholder no-usado.
  0,
);

async function computeDomainLockKey(client: PoolClient): Promise<string> {
  const { rows } = await client.query<{ k: string }>(
    "SELECT hashtext('f8-migration')::bigint::text AS k",
  );
  return rows[0]?.k ?? '0';
}

export interface RunLockHandle {
  readonly client: PoolClient;
  readonly key: string;
  readonly runId: string;
  released: boolean;
}

/**
 * Intenta adquirir el lock de dominio F8. Retorna handle con la
 * conexion dedicada (caller debe llamar releaseRunLockHandle al terminar
 * para liberar el lock y devolver la conexion al pool).
 *
 * Retorna null si el lock ya esta tomado (otra corrida activa).
 */
export async function tryAcquireRunLockHandle(
  pool: Pool,
  runId: string,
): Promise<RunLockHandle | null> {
  const client = await pool.connect();
  try {
    const key = await computeDomainLockKey(client);
    const { rows } = await client.query<{ acquired: boolean }>(
      'SELECT pg_try_advisory_lock($1::bigint) AS acquired',
      [key],
    );
    if (rows[0]?.acquired === true) {
      return { client, key, runId, released: false };
    }
    // Lock ocupado: devolvemos conn al pool y retornamos null.
    client.release();
    return null;
  } catch (err) {
    client.release();
    throw err;
  }
}

export async function releaseRunLockHandle(handle: RunLockHandle): Promise<void> {
  if (handle.released) return;
  try {
    await handle.client.query('SELECT pg_advisory_unlock($1::bigint)', [handle.key]);
  } catch {
    // La conexion pudo haberse perdido; el lock se libera igualmente
    // cuando la sesion muera. No-op defensivo.
  } finally {
    handle.released = true;
    handle.client.release();
  }
}

/**
 * Backwards-compat: wrappers por run_id que usan el lock de dominio.
 * El handle se guarda en un Map modulo-scope para permitir release
 * por run_id sin romper la API publica previa.
 */
const __lockHandlesByRun = new Map<string, RunLockHandle>();

export async function tryAcquireRunLock(pool: Pool, runId: string): Promise<boolean> {
  const h = await tryAcquireRunLockHandle(pool, runId);
  if (h === null) return false;
  __lockHandlesByRun.set(runId, h);
  return true;
}

export async function releaseRunLock(pool: Pool, runId: string): Promise<void> {
  const h = __lockHandlesByRun.get(runId);
  if (h) {
    await releaseRunLockHandle(h);
    __lockHandlesByRun.delete(runId);
    return;
  }
  // Fallback: si no hay handle (p.ej. test que llama release sin acquire),
  // lanzamos un unlock best-effort usando conexion nueva. Es idempotente.
  const client = await pool.connect();
  try {
    const key = await computeDomainLockKey(client);
    await client.query('SELECT pg_advisory_unlock($1::bigint)', [key]);
  } finally {
    client.release();
  }
}

// Shim: variable interna no usada, evita warning TS.
void F8_LOCK_DOMAIN_KEY;

// ------------------------------------------------------------
// migration_log writer (para el logger.createPgLogger)
// ------------------------------------------------------------

export function makeMigrationLogClient(pool: Pool): {
  insertMigrationLog: (entry: LogEntry) => Promise<void>;
} {
  return {
    async insertMigrationLog(entry: LogEntry): Promise<void> {
      await pool.query(
        `INSERT INTO migration_log
          (run_id, collection, op, severity, message, payload,
           count_fs, count_pg, skipped_count, checksum_fs, checksum_pg,
           started_at, ended_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          entry.runId,
          entry.collection,
          entry.op,
          entry.severity,
          entry.message ?? null,
          entry.payload ? JSON.stringify(entry.payload) : null,
          entry.countFs ?? null,
          entry.countPg ?? null,
          entry.skippedCount ?? null,
          entry.checksumFs ?? null,
          entry.checksumPg ?? null,
          entry.startedAt ?? null,
          entry.endedAt ?? null,
        ],
      );
    },
  };
}

// ------------------------------------------------------------
// Quarantine flush
// ------------------------------------------------------------

export async function flushQuarantine(
  pool: Pool,
  rows: readonly QuarantineRow[],
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Insert en batches de 100 para evitar queries gigantes.
    const CHUNK = 100;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const chunk = rows.slice(i, i + CHUNK);
      const vals: unknown[] = [];
      const ph: string[] = [];
      chunk.forEach((_row, idx) => {
        const b = idx * 7;
        ph.push(
          `($${b + 1}::uuid,$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7}::jsonb)`,
        );
      });
      for (const r of chunk) {
        vals.push(
          r.runId,
          r.sourceSystem,
          r.entity,
          r.sourceDocId,
          r.reasonCode,
          r.reasonDetail,
          JSON.stringify(r.rawJson),
        );
      }
      await client.query(
        `INSERT INTO migration_quarantine
          (run_id, source_system, entity, source_doc_id, reason_code, reason_detail, raw_json)
         VALUES ${ph.join(',')}`,
        vals,
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// ------------------------------------------------------------
// Before-images — R18 §6 captura estado previo antes de UPSERT
// ------------------------------------------------------------

/**
 * Captura el estado previo de las filas que van a ser escritas.
 * Por cada row:
 *   - Si existe: INSERT INTO migration_before_images operation='update'
 *     con before_state=JSON del row completo.
 *   - Si no existe: INSERT INTO migration_before_images operation='insert'
 *     con before_state=NULL.
 *
 * Debe llamarse DENTRO de la misma transaccion que el UPSERT para
 * garantizar atomicidad (either both commit or both rollback).
 */
async function captureBeforeImages(
  client: PoolClient,
  params: {
    table: string;
    pkCols: readonly string[];
    rows: readonly Record<string, unknown>[];
    runId: string;
  },
): Promise<void> {
  const { table, pkCols, rows, runId } = params;
  if (rows.length === 0) return;

  // Construye query SELECT con WHERE (pk1,pk2,...) IN ((...), (...)).
  // Para PK simple: WHERE pk IN ($1,$2,...).
  // Para PK compuesta: WHERE (a,b) IN (($1,$2),($3,$4)).
  const pkValues = rows.map((r) => pkCols.map((c) => r[c]));
  const nParams = pkValues.length * pkCols.length;

  let selectSql: string;
  const values: unknown[] = [];
  if (pkCols.length === 1) {
    const placeholders = pkValues.map((_v, i) => `$${i + 1}`);
    selectSql = `SELECT * FROM ${table} WHERE ${pkCols[0]} IN (${placeholders.join(',')})`;
    for (const v of pkValues) values.push(v[0]);
  } else {
    const groups = pkValues.map((_v, i) => {
      const start = i * pkCols.length + 1;
      const ph = pkCols.map((_c, ci) => `$${start + ci}`);
      return `(${ph.join(',')})`;
    });
    selectSql = `SELECT * FROM ${table} WHERE (${pkCols.join(',')}) IN (${groups.join(',')})`;
    for (const v of pkValues) values.push(...v);
  }
  void nParams; // used for debugging only

  const { rows: existing } = await client.query<Record<string, unknown>>(selectSql, values);

  // Build a lookup: pk_json -> existing row.
  const existingMap = new Map<string, Record<string, unknown>>();
  for (const r of existing) {
    const pkJson = JSON.stringify(
      Object.fromEntries(pkCols.map((c) => [c, r[c]])),
    );
    existingMap.set(pkJson, r);
  }

  // Build INSERT para migration_before_images.
  const biRows: { pk_json: string; before_state: string | null; operation: 'insert' | 'update' }[] = [];
  for (const r of rows) {
    const pkJson = JSON.stringify(
      Object.fromEntries(pkCols.map((c) => [c, r[c]])),
    );
    const prev = existingMap.get(pkJson);
    if (prev) {
      biRows.push({
        pk_json: pkJson,
        before_state: JSON.stringify(prev),
        operation: 'update',
      });
    } else {
      biRows.push({ pk_json: pkJson, before_state: null, operation: 'insert' });
    }
  }

  if (biRows.length === 0) return;
  const insPlaceholders: string[] = [];
  const insVals: unknown[] = [];
  biRows.forEach((r, i) => {
    const b = i * 5;
    insPlaceholders.push(
      `($${b + 1}::uuid, $${b + 2}, $${b + 3}::jsonb, $${b + 4}::jsonb, $${b + 5})`,
    );
    insVals.push(runId, table, r.pk_json, r.before_state, r.operation);
  });
  await client.query(
    `INSERT INTO migration_before_images
       (run_id, table_name, pk_json, before_state, operation)
     VALUES ${insPlaceholders.join(',')}`,
    insVals,
  );
}

// ------------------------------------------------------------
// Rollback por run_id — R18 §6 restauracion segura
// ------------------------------------------------------------

/**
 * R17: DELETE WHERE f8_run_id = runId. Problema: elimina REGISTROS
 *   PREEXISTENTES actualizados por la migracion (porque UPDATE
 *   marco f8_run_id con el run actual).
 *
 * R18 §6: usa migration_before_images para distinguir:
 *   - operation='insert'  -> DELETE la fila.
 *   - operation='update'  -> UPDATE restaurando before_state.
 *
 * Optimistic lock: si el before_image NO es el mas reciente para esa
 * (table, pk) — i.e. existe otro id > current — otro proceso modifico
 * el registro despues de la migracion. Se marca como rollback_conflict
 * en migration_quarantine y NO se sobreescribe.
 *
 * Verificacion FK: antes de un DELETE comprobamos que no haya rows
 * dependientes que quedarian huerfanas. Si las hay, se agrega a
 * quarantine con rollback_conflict.
 */
export async function rollbackByRunId(
  pool: Pool,
  runId: string,
): Promise<Record<string, number>> {
  const result: Record<string, number> = {};

  // 1) Verifica si existe migration_before_images. Si no, cae a comportamiento R17
  //    (compat: tests legacy pre-R18 que no capturaron before-images).
  const { rows: hasTbl } = await pool.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.tables
        WHERE table_name = 'migration_before_images'
     ) AS exists`,
  );
  if (!hasTbl[0]?.exists) {
    return rollbackByRunIdLegacy(pool, runId);
  }

  // 2) Lee before_images del run (orden FK-safe: hojas primero).
  //    Agrupadas por tabla; dentro de cada tabla, DESC id (ultima accion primero).
  const { rows: tables } = await pool.query<{ table_name: string }>(
    `SELECT DISTINCT table_name
       FROM migration_before_images
      WHERE run_id = $1::uuid`,
    [runId],
  );

  // Orden FK-safe. Si una tabla no aparece en TABLES_ORDER, se procesa al final.
  const TABLES_ORDER: readonly string[] = [
    'notifications',
    'tasks',
    'visit_photos',
    'visits',
    'target_altas',
    'targets',
    'forecast_point',
    'forecast_subfamilia_output',
    'forecast_run',
    'forecast_config',
    'client_buyer_stats_top_sku',
    'client_buyer_stats_top_categoria',
    'client_buyer_stats_window',
    'client_buyer_stats',
    'stock_snapshots',
    'pedido_lineas',
    'pedidos',
    'productos',
    'clientes',
    'vendedores',
  ];
  const tableSet = new Set(tables.map((r) => r.table_name));
  const orderedTables = TABLES_ORDER.filter((t) => tableSet.has(t)).concat(
    Array.from(tableSet).filter((t) => !TABLES_ORDER.includes(t)),
  );

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const quarantineRows: QuarantineRow[] = [];

    for (const tbl of orderedTables) {
      let tableCount = 0;

      // Lee before_images para esta tabla (orden DESC para procesar la mas reciente primero).
      const { rows: images } = await client.query<{
        id: string;
        pk_json: Record<string, unknown>;
        before_state: Record<string, unknown> | null;
        operation: 'insert' | 'update';
      }>(
        `SELECT id, pk_json, before_state, operation
           FROM migration_before_images
          WHERE run_id = $1::uuid AND table_name = $2
          ORDER BY id DESC`,
        [runId, tbl],
      );

      // De-dup por pk_json (si mismo run_id updated la misma PK varias veces,
      // usamos la primera entrada = la MAS vieja temporalmente, para
      // restaurar al estado pre-run genuino).
      const dedupMap = new Map<string, typeof images[number]>();
      for (const img of images.slice().reverse()) {
        const key = JSON.stringify(img.pk_json);
        if (!dedupMap.has(key)) dedupMap.set(key, img);
      }

      for (const img of dedupMap.values()) {
        // Optimistic lock: existe algun otro before_image con id > img.id
        // para la misma (table, pk_json) pero de OTRO run_id? Significa que
        // otro proceso modifico el registro post-migracion.
        const { rows: conflicts } = await client.query<{ run_id: string; id: string }>(
          `SELECT run_id, id FROM migration_before_images
            WHERE table_name = $1 AND pk_json = $2::jsonb AND id > $3 AND run_id <> $4::uuid
            LIMIT 1`,
          [tbl, JSON.stringify(img.pk_json), img.id, runId],
        );
        if (conflicts.length > 0) {
          quarantineRows.push({
            runId,
            sourceSystem: 'firestore',
            entity: tbl,
            sourceDocId: JSON.stringify(img.pk_json),
            reasonCode: 'rollback_conflict',
            reasonDetail: `modified post-migration by run_id=${conflicts[0]!.run_id}`,
            rawJson: { pk: img.pk_json, before_state: img.before_state, operation: img.operation },
          });
          continue;
        }

        if (img.operation === 'insert') {
          // Verificar FKs dependientes antes de delete.
          const whereClause = buildPkWhere(img.pk_json);
          // Chequeo defensivo: si la fila ya no existe (ya fue borrada), skip.
          const existsRes = await client.query(
            `SELECT 1 FROM ${tbl} WHERE ${whereClause.sql} LIMIT 1`,
            whereClause.values,
          );
          if (existsRes.rowCount === 0) continue;

          // Dependencias FK: intentamos DELETE; si falla por FK violation,
          // quedamos en quarantine (PG CASCADE o RESTRICT define el comportamiento).
          try {
            const delRes = await client.query(
              `DELETE FROM ${tbl} WHERE ${whereClause.sql}`,
              whereClause.values,
            );
            tableCount += delRes.rowCount ?? 0;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            quarantineRows.push({
              runId,
              sourceSystem: 'firestore',
              entity: tbl,
              sourceDocId: JSON.stringify(img.pk_json),
              reasonCode: 'rollback_conflict',
              reasonDetail: `FK dependency: ${msg.slice(0, 200)}`,
              rawJson: { pk: img.pk_json },
            });
            // Re-abrir transaccion tras error.
            await client.query('ROLLBACK');
            await client.query('BEGIN');
          }
        } else {
          // operation='update': restaurar before_state.
          if (img.before_state === null) continue;
          const whereClause = buildPkWhere(img.pk_json);
          // Construye SET con todas las columnas del before_state, excepto PK.
          const setCols: string[] = [];
          const setVals: unknown[] = [];
          let idx = whereClause.values.length;
          for (const [col, val] of Object.entries(img.before_state)) {
            if (col in img.pk_json) continue;
            idx += 1;
            setCols.push(`${col} = $${idx}`);
            // Serializa objetos/arrays a JSON para columnas JSONB; PG hace cast implicito con el driver.
            if (val !== null && typeof val === 'object') {
              setVals.push(JSON.stringify(val));
            } else {
              setVals.push(val);
            }
          }
          if (setCols.length === 0) continue;
          const sql = `UPDATE ${tbl} SET ${setCols.join(', ')} WHERE ${whereClause.sql}`;
          const params = [...whereClause.values, ...setVals];
          try {
            const updRes = await client.query(sql, params);
            tableCount += updRes.rowCount ?? 0;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            quarantineRows.push({
              runId,
              sourceSystem: 'firestore',
              entity: tbl,
              sourceDocId: JSON.stringify(img.pk_json),
              reasonCode: 'rollback_conflict',
              reasonDetail: `restore failed: ${msg.slice(0, 200)}`,
              rawJson: { pk: img.pk_json, before_state: img.before_state },
            });
            await client.query('ROLLBACK');
            await client.query('BEGIN');
          }
        }
      }

      if (tableCount > 0) result[tbl] = tableCount;
    }

    await client.query(
      `INSERT INTO migration_log (run_id, collection, op, severity, message)
       VALUES ($1::uuid, '_run', 'rollback', 'INFO', $2)`,
      [runId, `rollback OK: ${JSON.stringify(result)} quarantine=${quarantineRows.length}`],
    );
    await client.query('COMMIT');

    // Flush quarantine conflictos en transaccion aparte (append-only).
    if (quarantineRows.length > 0) {
      await flushQuarantine(pool, quarantineRows);
    }
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return result;
}

function buildPkWhere(pkJson: Record<string, unknown>): {
  sql: string;
  values: unknown[];
} {
  const cols = Object.keys(pkJson);
  const values = cols.map((c) => pkJson[c]);
  const sql = cols.map((c, i) => `${c} = $${i + 1}`).join(' AND ');
  return { sql, values };
}

/**
 * Fallback R17 (sin before-images). Solo se invoca si la migracion 031 no corrio.
 * NO SE RECOMIENDA (puede borrar datos preexistentes).
 */
async function rollbackByRunIdLegacy(
  pool: Pool,
  runId: string,
): Promise<Record<string, number>> {
  const TABLES: readonly string[] = [
    'notifications',
    'tasks',
    'visit_photos',
    'visits',
    'target_altas',
    'targets',
    'forecast_point',
    'forecast_subfamilia_output',
    'forecast_run',
    'forecast_config',
    'client_buyer_stats_top_sku',
    'client_buyer_stats_top_categoria',
    'client_buyer_stats_window',
    'client_buyer_stats',
    'stock_snapshots',
    'pedido_lineas',
    'pedidos',
    'productos',
    'clientes',
    'vendedores',
  ];
  const result: Record<string, number> = {};
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const tbl of TABLES) {
      const { rows: cols } = await client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_name = $1 AND column_name = 'f8_run_id'`,
        [tbl],
      );
      if (cols.length === 0) continue;
      const res = await client.query(
        `DELETE FROM ${tbl} WHERE f8_run_id = $1::uuid`,
        [runId],
      );
      result[tbl] = res.rowCount ?? 0;
    }
    await client.query(
      `INSERT INTO migration_log (run_id, collection, op, severity, message)
       VALUES ($1::uuid, '_run', 'rollback', 'INFO', $2)`,
      [runId, `rollback (legacy) OK: ${JSON.stringify(result)}`],
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return result;
}

// ------------------------------------------------------------
// Resume: lee collections ya 'ok' para un run_id
// ------------------------------------------------------------

export async function listCompletedCollections(
  pool: Pool,
  runId: string,
): Promise<Set<string>> {
  const { rows } = await pool.query<{ collection: string }>(
    `SELECT DISTINCT collection
       FROM migration_log
      WHERE run_id = $1::uuid
        AND op = 'migrate'
        AND severity IN ('INFO','WARN')
        AND collection NOT IN ('_run')`,
    [runId],
  );
  return new Set(rows.map((r) => r.collection));
}

// ------------------------------------------------------------
// Reconciliacion
// ------------------------------------------------------------

export async function reconcileCounts(
  pool: Pool,
  runId: string,
): Promise<Record<string, number>> {
  const TABLES: readonly string[] = [
    'vendedores',
    'clientes',
    'productos',
    'pedidos',
    'pedido_lineas',
    'stock_snapshots',
    'client_buyer_stats',
    'client_buyer_stats_window',
    'forecast_run',
    'forecast_subfamilia_output',
    'forecast_point',
    'forecast_config',
    'targets',
    'target_altas',
    'visits',
    'visit_photos',
    'tasks',
    'notifications',
  ];
  const out: Record<string, number> = {};
  for (const tbl of TABLES) {
    const { rows: cols } = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_name=$1 AND column_name='f8_run_id'`,
      [tbl],
    );
    const hasRun = cols.length > 0;
    const sql = hasRun
      ? `SELECT COUNT(*)::int AS c FROM ${tbl} WHERE f8_run_id = $1::uuid`
      : `SELECT COUNT(*)::int AS c FROM ${tbl}`;
    const params = hasRun ? [runId] : [];
    const { rows } = await pool.query<{ c: number }>(sql, params);
    out[tbl] = rows[0]?.c ?? 0;
  }
  return out;
}

// ------------------------------------------------------------
// Writers
// ------------------------------------------------------------

function buildMultiRowInsert(
  table: string,
  columns: readonly string[],
  rows: readonly Record<string, unknown>[],
  conflict: {
    conflictCols: readonly string[];
    updateCols: readonly string[];
    whereNewer: boolean;
    /**
     * Si la unique restriction es parcial (p.ej. WHERE col IS NOT NULL),
     * PostgreSQL exige el predicate al final de ON CONFLICT (col).
     */
    conflictPredicate?: string;
  },
): { sql: string; values: unknown[] } {
  const values: unknown[] = [];
  const placeholders: string[] = [];
  rows.forEach((r, idx) => {
    const ph: string[] = [];
    columns.forEach((col, ci) => {
      values.push(r[col]);
      ph.push(`$${idx * columns.length + ci + 1}`);
    });
    placeholders.push(`(${ph.join(',')})`);
  });
  const setClause = conflict.updateCols
    .map((c) => `${c} = EXCLUDED.${c}`)
    .join(', ');
  const whereClause = conflict.whereNewer
    ? ` WHERE ${table}.source_updated_at IS NULL OR EXCLUDED.source_updated_at IS NULL OR EXCLUDED.source_updated_at >= ${table}.source_updated_at`
    : '';
  const predicate = conflict.conflictPredicate ? ` WHERE ${conflict.conflictPredicate}` : '';
  const sql = `INSERT INTO ${table} (${columns.join(',')})
    VALUES ${placeholders.join(',')}
    ON CONFLICT (${conflict.conflictCols.join(',')})${predicate} DO UPDATE SET ${setClause}${whereClause}`;
  return { sql, values };
}

async function runWriteTxn<T>(
  client: PoolClient,
  fn: () => Promise<T>,
): Promise<T> {
  await client.query('BEGIN');
  try {
    const r = await fn();
    await client.query('COMMIT');
    return r;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

/**
 * Chequea si existe la tabla migration_before_images. Cacheado al nivel
 * de PoolClient para evitar queries repetidas por txn.
 */
const __beforeImagesAvailableCache = new WeakMap<PoolClient, boolean>();
async function beforeImagesTableAvailable(client: PoolClient): Promise<boolean> {
  const cached = __beforeImagesAvailableCache.get(client);
  if (cached !== undefined) return cached;
  const { rows } = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.tables
        WHERE table_name = 'migration_before_images'
     ) AS exists`,
  );
  const ok = rows[0]?.exists === true;
  __beforeImagesAvailableCache.set(client, ok);
  return ok;
}

/**
 * Captura before-images SOLO si la tabla existe (migracion 031 aplicada).
 * Idempotente: si no existe, se comporta como no-op (back-compat).
 */
async function maybeCaptureBeforeImages(
  client: PoolClient,
  params: {
    table: string;
    pkCols: readonly string[];
    rows: readonly Record<string, unknown>[];
    runId: string;
  },
): Promise<void> {
  const avail = await beforeImagesTableAvailable(client);
  if (!avail) return;
  await captureBeforeImages(client, params);
}

// --- Vendedores ---
export async function upsertVendedores(
  pool: Pool,
  rows: readonly VendedorPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId, source_updated_at: null }));
      await maybeCaptureBeforeImages(client, {
        table: 'vendedores',
        pkCols: ['id'],
        rows: augmented as unknown as Record<string, unknown>[],
        runId,
      });
      const q = buildMultiRowInsert(
        'vendedores',
        ['id', 'nombre', 'email', 'zona', 'activo', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['id'],
          updateCols: ['nombre', 'email', 'zona', 'activo', 'f8_run_id'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

// --- Clientes ---
export async function upsertClientes(
  pool: Pool,
  rows: readonly ClientePg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId, source_updated_at: null }));
      await maybeCaptureBeforeImages(client, {
        table: 'clientes',
        pkCols: ['id'],
        rows: augmented as unknown as Record<string, unknown>[],
        runId,
      });
      const q = buildMultiRowInsert(
        'clientes',
        ['id', 'card_code', 'razon_social', 'cuit', 'provincia', 'localidad', 'vendedor_id', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['id'],
          updateCols: ['card_code', 'razon_social', 'cuit', 'provincia', 'localidad', 'vendedor_id', 'f8_run_id'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

// --- Productos ---
export async function upsertProductos(
  pool: Pool,
  rows: readonly ProductoPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      await maybeCaptureBeforeImages(client, {
        table: 'productos',
        pkCols: ['sku'],
        rows: augmented as unknown as Record<string, unknown>[],
        runId,
      });
      const q = buildMultiRowInsert(
        'productos',
        ['sku', 'nombre', 'marca', 'familia', 'subfamilia', 'precio_lista', 'moneda', 'activo', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['sku'],
          updateCols: ['nombre', 'marca', 'familia', 'subfamilia', 'precio_lista', 'moneda', 'activo', 'f8_run_id'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

// --- Pedidos ---
export async function upsertPedidosHeader(
  pool: Pool,
  rows: readonly PedidoPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      // PK natural usada para rollback = id (Pedidos es tabla con PK id, legacy_firestore_id es unique partial).
      await maybeCaptureBeforeImages(client, {
        table: 'pedidos',
        pkCols: ['id'],
        rows: augmented as unknown as Record<string, unknown>[],
        runId,
      });
      const q = buildMultiRowInsert(
        'pedidos',
        ['id', 'legacy_firestore_id', 'vendedor_id', 'cliente_id', 'state', 'doc_num', 'notas', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['legacy_firestore_id'],
          conflictPredicate: 'legacy_firestore_id IS NOT NULL',
          updateCols: ['vendedor_id', 'cliente_id', 'state', 'doc_num', 'notas', 'f8_run_id'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

export async function upsertPedidosLineas(
  pool: Pool,
  rows: readonly PedidoLineaPg[],
  _runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      // pedido_lineas no tiene PK natural distinta de (id); ON CONFLICT (id).
      // R14 agrego qty_open NOT NULL con backfill = cantidad. Inicializamos.
      const augmented = rows.map((r) => ({ ...r, qty_open: r.cantidad }));
      // pedido_lineas no tiene f8_run_id; before-images solo si la tabla aun asi
      // participa de una entity "pedido_lineas" dependiente del parent runId.
      // Usamos _runId (shadow) para asociar.
      await maybeCaptureBeforeImages(client, {
        table: 'pedido_lineas',
        pkCols: ['id'],
        rows: augmented as unknown as Record<string, unknown>[],
        runId: _runId,
      });
      const q = buildMultiRowInsert(
        'pedido_lineas',
        ['id', 'pedido_id', 'sku', 'cantidad', 'precio_unitario', 'qty_open'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['id'],
          updateCols: ['pedido_id', 'sku', 'cantidad', 'precio_unitario', 'qty_open'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

// --- Stock snapshots ---
export async function upsertStock(
  pool: Pool,
  rows: readonly StockSnapshotPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      // stock_snapshots PK: (sku, deposito, as_of). Pero el schema R10
      // usa un PK sintetico. Verificamos columnas.
      const { rows: pkCols } = await client.query<{ attname: string }>(
        `SELECT a.attname FROM pg_index i
          JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
         WHERE i.indrelid = 'stock_snapshots'::regclass AND i.indisprimary`,
      );
      const pkNames = pkCols.map((r) => r.attname);
      const conflictCols = pkNames.length > 0 ? pkNames : ['sku', 'deposito', 'as_of'];

      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      await maybeCaptureBeforeImages(client, {
        table: 'stock_snapshots',
        pkCols: conflictCols,
        rows: augmented as unknown as Record<string, unknown>[],
        runId,
      });
      const q = buildMultiRowInsert(
        'stock_snapshots',
        ['sku', 'deposito', 'libre', 'reservado', 'libre_transito', 'as_of', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols,
          updateCols: ['libre', 'reservado', 'libre_transito', 'as_of', 'f8_run_id'],
          whereNewer: false,
        },
      );
      try {
        await client.query(q.sql, q.values);
      } catch (err) {
        // Si PK sintetico (id) sin natural, fallback: INSERT sin conflict (acepta dups).
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('no unique') || msg.includes('does not match')) {
          const plain = `INSERT INTO stock_snapshots (sku, deposito, libre, reservado, libre_transito, as_of, f8_run_id)
             VALUES ${augmented
               .map(
                 (_, i) =>
                   `($${i * 7 + 1}, $${i * 7 + 2}, $${i * 7 + 3}, $${i * 7 + 4}, $${i * 7 + 5}, $${i * 7 + 6}::timestamptz, $${i * 7 + 7}::uuid)`,
               )
               .join(',')}`;
          const plainVals: unknown[] = [];
          for (const r of augmented) {
            plainVals.push(r.sku, r.deposito, r.libre, r.reservado, r.libre_transito, r.as_of, r.f8_run_id);
          }
          await client.query(plain, plainVals);
        } else {
          throw err;
        }
      }
    });
  } finally {
    client.release();
  }
}

// --- Buyer stats (4 tablas) ---
export async function upsertBuyerStatsHeader(
  pool: Pool,
  rows: readonly BuyerStatsPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      await maybeCaptureBeforeImages(client, {
        table: 'client_buyer_stats',
        pkCols: ['card_code'],
        rows: augmented as unknown as Record<string, unknown>[],
        runId,
      });
      const q = buildMultiRowInsert(
        'client_buyer_stats',
        ['card_code', 'card_name', 'provincia', 'localidad', 'direccion', 'last_run_at',
          'legacy_firestore_id', 'source_updated_at', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['card_code'],
          updateCols: ['card_name', 'provincia', 'localidad', 'direccion', 'last_run_at',
            'source_updated_at', 'f8_run_id'],
          whereNewer: true,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

export async function upsertBuyerWindows(
  pool: Pool,
  rows: readonly BuyerWindowPg[],
  _runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      await maybeCaptureBeforeImages(client, {
        table: 'client_buyer_stats_window',
        pkCols: ['card_code', 'window_months'],
        rows: rows as unknown as Record<string, unknown>[],
        runId: _runId,
      });
      const q = buildMultiRowInsert(
        'client_buyer_stats_window',
        ['card_code', 'window_months', 'monto_total', 'monto_bruto', 'notas_credito_ars',
          'notas_credito_count', 'facturas_count', 'monto_promedio', 'primera_compra',
          'ultima_compra', 'frecuencia_dias', 'facturas_por_mes', 'dias_desde_ultima'],
        rows as unknown as Record<string, unknown>[],
        {
          conflictCols: ['card_code', 'window_months'],
          updateCols: ['monto_total', 'monto_bruto', 'notas_credito_ars', 'notas_credito_count',
            'facturas_count', 'monto_promedio', 'primera_compra', 'ultima_compra',
            'frecuencia_dias', 'facturas_por_mes', 'dias_desde_ultima'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

export async function upsertBuyerTopSku(
  pool: Pool,
  rows: readonly BuyerTopSkuPg[],
  runId: string = '00000000-0000-0000-0000-000000000000',
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      await maybeCaptureBeforeImages(client, {
        table: 'client_buyer_stats_top_sku',
        pkCols: ['card_code', 'window_months', 'rank_pos'],
        rows: rows as unknown as Record<string, unknown>[],
        runId,
      });
      const q = buildMultiRowInsert(
        'client_buyer_stats_top_sku',
        ['card_code', 'window_months', 'rank_pos', 'sku', 'nombre', 'qty', 'monto', 'pct_monto', 'categoria'],
        rows as unknown as Record<string, unknown>[],
        {
          conflictCols: ['card_code', 'window_months', 'rank_pos'],
          updateCols: ['sku', 'nombre', 'qty', 'monto', 'pct_monto', 'categoria'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

export async function upsertBuyerTopCategoria(
  pool: Pool,
  rows: readonly BuyerTopCategoriaPg[],
  runId: string = '00000000-0000-0000-0000-000000000000',
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      await maybeCaptureBeforeImages(client, {
        table: 'client_buyer_stats_top_categoria',
        pkCols: ['card_code', 'window_months', 'rank_pos'],
        rows: rows as unknown as Record<string, unknown>[],
        runId,
      });
      const q = buildMultiRowInsert(
        'client_buyer_stats_top_categoria',
        ['card_code', 'window_months', 'rank_pos', 'categoria', 'monto', 'pct_monto'],
        rows as unknown as Record<string, unknown>[],
        {
          conflictCols: ['card_code', 'window_months', 'rank_pos'],
          updateCols: ['categoria', 'monto', 'pct_monto'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

// --- Forecast (4 tablas) ---
export async function upsertForecastRuns(
  pool: Pool,
  rows: readonly ForecastRunPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      // Para evitar violar uq_forecast_run_current (parcial sobre is_current),
      // primero bajamos is_current=false si llega uno nuevo con is_current=true.
      const anyCurrent = rows.some((r) => r.is_current);
      if (anyCurrent) {
        await client.query(
          "UPDATE forecast_run SET is_current = FALSE WHERE is_current = TRUE AND version_id <> ANY($1::text[])",
          [rows.filter((r) => r.is_current).map((r) => r.version_id)],
        );
      }
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      await maybeCaptureBeforeImages(client, {
        table: 'forecast_run',
        pkCols: ['version_id'],
        rows: augmented as unknown as Record<string, unknown>[],
        runId,
      });
      const q = buildMultiRowInsert(
        'forecast_run',
        ['version_id', 'approach', 'generated_at', 'is_current', 'wape_median',
          'n_subfamilias', 'n_wape_lt_03', 'n_wape_lt_05',
          'legacy_firestore_id', 'source_updated_at', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['version_id'],
          updateCols: ['approach', 'generated_at', 'is_current', 'wape_median',
            'n_subfamilias', 'n_wape_lt_03', 'n_wape_lt_05',
            'source_updated_at', 'f8_run_id'],
          whereNewer: true,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

export async function upsertForecastSubfamilias(
  pool: Pool,
  rows: readonly ForecastSubfamiliaPg[],
  runId: string = '00000000-0000-0000-0000-000000000000',
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      await maybeCaptureBeforeImages(client, {
        table: 'forecast_subfamilia_output',
        pkCols: ['version_id', 'subfamilia_slug'],
        rows: rows as unknown as Record<string, unknown>[],
        runId,
      });
      const q = buildMultiRowInsert(
        'forecast_subfamilia_output',
        ['version_id', 'subfamilia_slug', 'subfamilia', 'wape', 'bias', 'mae',
          'n_obs', 'horizon', 'backtest_h', 'backtest_windows', 'approach'],
        rows as unknown as Record<string, unknown>[],
        {
          conflictCols: ['version_id', 'subfamilia_slug'],
          updateCols: ['subfamilia', 'wape', 'bias', 'mae', 'n_obs', 'horizon',
            'backtest_h', 'backtest_windows', 'approach'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

export async function upsertForecastPoints(
  pool: Pool,
  rows: readonly ForecastPointPg[],
  runId: string = '00000000-0000-0000-0000-000000000000',
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      await maybeCaptureBeforeImages(client, {
        table: 'forecast_point',
        pkCols: ['version_id', 'subfamilia_slug', 'ds'],
        rows: rows as unknown as Record<string, unknown>[],
        runId,
      });
      const q = buildMultiRowInsert(
        'forecast_point',
        ['version_id', 'subfamilia_slug', 'ds', 'h', 'y_hat', 'pi_lo', 'pi_hi', 'model', 'alpha'],
        rows as unknown as Record<string, unknown>[],
        {
          conflictCols: ['version_id', 'subfamilia_slug', 'ds'],
          updateCols: ['h', 'y_hat', 'pi_lo', 'pi_hi', 'model', 'alpha'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

export async function upsertForecastConfig(
  pool: Pool,
  rows: readonly ForecastConfigPg[],
  runId: string = '00000000-0000-0000-0000-000000000000',
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      await maybeCaptureBeforeImages(client, {
        table: 'forecast_config',
        pkCols: ['bucket', 'key'],
        rows: rows as unknown as Record<string, unknown>[],
        runId,
      });
      const q = buildMultiRowInsert(
        'forecast_config',
        ['bucket', 'key', 'value_numeric', 'value_boolean', 'value_text', 'updated_by'],
        rows as unknown as Record<string, unknown>[],
        {
          conflictCols: ['bucket', 'key'],
          updateCols: ['value_numeric', 'value_boolean', 'value_text', 'updated_by'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

// --- Targets ---
export async function upsertTargets(
  pool: Pool,
  rows: readonly TargetPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      await maybeCaptureBeforeImages(client, {
        table: 'targets',
        pkCols: ['vendedor_id', 'year', 'month'],
        rows: augmented as unknown as Record<string, unknown>[],
        runId,
      });
      const q = buildMultiRowInsert(
        'targets',
        ['vendedor_id', 'year', 'month', 'target_ars', 'target_reel', 'target_canas',
          'target_lineas', 'target_visitas', 'updated_by', 'updated_by_email',
          'legacy_doc_id', 'source_updated_at', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['vendedor_id', 'year', 'month'],
          updateCols: ['target_ars', 'target_reel', 'target_canas', 'target_lineas',
            'target_visitas', 'updated_by', 'updated_by_email', 'legacy_doc_id',
            'source_updated_at', 'f8_run_id'],
          whereNewer: true,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

export async function upsertTargetAltas(
  pool: Pool,
  rows: readonly TargetAltasPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      await maybeCaptureBeforeImages(client, {
        table: 'target_altas',
        pkCols: ['vendedor_id', 'year', 'month'],
        rows: augmented as unknown as Record<string, unknown>[],
        runId,
      });
      const q = buildMultiRowInsert(
        'target_altas',
        ['vendedor_id', 'year', 'month', 'alta_ids', 'updated_by',
          'legacy_firestore_id', 'source_updated_at', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['vendedor_id', 'year', 'month'],
          updateCols: ['alta_ids', 'updated_by', 'legacy_firestore_id',
            'source_updated_at', 'f8_run_id'],
          whereNewer: true,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

// --- Visits + photos ---
export async function upsertVisits(
  pool: Pool,
  rows: readonly VisitPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      await maybeCaptureBeforeImages(client, {
        table: 'visits',
        pkCols: ['id'],
        rows: augmented as unknown as Record<string, unknown>[],
        runId,
      });
      const q = buildMultiRowInsert(
        'visits',
        ['id', 'legacy_firestore_id', 'cliente_id', 'vendedor_id', 'interaction_type',
          'forma_contacto', 'owner_uid', 'created_by_uid', 'on_behalf_of', 'fecha',
          'tienda', 'provincia', 'localidad', 'comentario',
          'gps_status', 'gps_lat', 'gps_lon', 'gps_accuracy_m', 'gps_captured_at',
          'gps_distance_m', 'gps_ref_lat', 'gps_ref_lon', 'gps_ref_source', 'gps_error',
          'source_updated_at', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['legacy_firestore_id'],
          conflictPredicate: 'legacy_firestore_id IS NOT NULL',
          updateCols: ['cliente_id', 'vendedor_id', 'interaction_type', 'forma_contacto',
            'owner_uid', 'created_by_uid', 'on_behalf_of', 'fecha', 'tienda', 'provincia',
            'localidad', 'comentario', 'gps_status', 'gps_lat', 'gps_lon', 'gps_accuracy_m',
            'gps_captured_at', 'gps_distance_m', 'gps_ref_lat', 'gps_ref_lon',
            'gps_ref_source', 'gps_error', 'source_updated_at', 'f8_run_id'],
          whereNewer: true,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

export async function upsertVisitPhotos(
  pool: Pool,
  rows: readonly VisitPhotoPg[],
  runId: string = '00000000-0000-0000-0000-000000000000',
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      // visit_photos tiene trigger cap=20 por visit_id (BEFORE INSERT). Insert directo.
      await maybeCaptureBeforeImages(client, {
        table: 'visit_photos',
        pkCols: ['id'],
        rows: rows as unknown as Record<string, unknown>[],
        runId,
      });
      const q = buildMultiRowInsert(
        'visit_photos',
        ['id', 'visit_id', 'storage_path', 'bucket', 'mime_type', 'size_bytes', 'captured_at', 'sha256'],
        rows as unknown as Record<string, unknown>[],
        {
          conflictCols: ['id'],
          updateCols: ['storage_path', 'bucket', 'mime_type', 'size_bytes', 'captured_at', 'sha256'],
          whereNewer: false,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

// --- Tasks ---
export async function upsertTasks(
  pool: Pool,
  rows: readonly TaskPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      await maybeCaptureBeforeImages(client, {
        table: 'tasks',
        pkCols: ['id'],
        rows: augmented as unknown as Record<string, unknown>[],
        runId,
      });
      const q = buildMultiRowInsert(
        'tasks',
        ['id', 'legacy_firestore_id', 'vendedor_id', 'cliente_id', 'visit_id',
          'title', 'notes', 'state', 'priority', 'due_date', 'completed_at',
          'created_by_uid', 'source_updated_at', 'f8_run_id'],
        augmented as unknown as Record<string, unknown>[],
        {
          conflictCols: ['legacy_firestore_id'],
          conflictPredicate: 'legacy_firestore_id IS NOT NULL',
          updateCols: ['vendedor_id', 'cliente_id', 'visit_id', 'title', 'notes',
            'state', 'priority', 'due_date', 'completed_at', 'created_by_uid',
            'source_updated_at', 'f8_run_id'],
          whereNewer: true,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}

// --- Notifications ---
export async function upsertNotifications(
  pool: Pool,
  rows: readonly NotificationPg[],
  runId: string,
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await runWriteTxn(client, async () => {
      const augmented = rows.map((r) => ({ ...r, f8_run_id: runId }));
      // Columna payload es JSONB; serializar a string si es objeto.
      const normalized = augmented.map((r) => ({
        ...r,
        payload: r.payload !== null ? JSON.stringify(r.payload) : null,
      }));
      await maybeCaptureBeforeImages(client, {
        table: 'notifications',
        pkCols: ['id'],
        rows: normalized as unknown as Record<string, unknown>[],
        runId,
      });
      const q = buildMultiRowInsert(
        'notifications',
        ['id', 'legacy_firestore_id', 'idempotency_key', 'type', 'channel',
          'target_uid', 'target_email', 'from_uid', 'from_email',
          'title', 'body', 'payload', 'state', 'sent_at', 'read_at', 'attempts',
          'source_updated_at', 'f8_run_id'],
        normalized as unknown as Record<string, unknown>[],
        {
          conflictCols: ['target_uid', 'idempotency_key'],
          updateCols: ['type', 'channel', 'target_email', 'from_uid', 'from_email',
            'title', 'body', 'payload', 'state', 'sent_at', 'read_at', 'attempts',
            'legacy_firestore_id', 'source_updated_at', 'f8_run_id'],
          whereNewer: true,
        },
      );
      await client.query(q.sql, q.values);
    });
  } finally {
    client.release();
  }
}
