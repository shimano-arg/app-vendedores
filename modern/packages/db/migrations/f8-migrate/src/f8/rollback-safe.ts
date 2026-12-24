/**
 * R19 Frente C §6 + R20 Frente D §10 + R22 Frente B §6 — rollback definitivo seguro F8.
 *
 * Cambios R22 (critica a R21/037):
 *   - El R21 usaba row_checksum = sha256(estado PRE-write). Error: despues
 *     del UPSERT la fila ya no esta en ese estado; el checksum nunca
 *     matchea el actual. Peor: una modificacion LEGITIMA de F8 se confundia
 *     con cambio comercial.
 *   - R22 usa post_write_checksum = sha256(estado POST-write). Durante
 *     rollback: current_checksum vs post_write_checksum.
 *       match -> fila sigue como F8 la dejo -> restaurar pre_write_row_json.
 *       mismatch -> hubo cambio comercial posterior -> quarantine.
 *   - Fallback timestamp R20 §10 ELIMINADO para operation != 'test'. Si
 *     post_write_checksum IS NULL para una before-image que requeriria
 *     verificacion, lanza error explicito.
 *   - Soporta operation='delete' (F8 borro una fila): si current row sigue
 *     NULL, re-INSERT pre_write_row_json; si current row existe, quarantine.
 *   - TOCTOU: SELECT current + compute + UPDATE/DELETE todo en BEGIN...COMMIT
 *     SERIALIZABLE (ya se hacia en R19/R20; R22 refuerza).
 *   - Multiples UPSERTs intra-run: usa MAX(operation_sequence) para obtener
 *     el post_write_checksum VIGENTE (ultimo write).
 */

import type { Pool } from 'pg';
import type { QuarantineRow } from '../quarantine.js';
import {
  checkBeforeImagesAvailability,
  computeRowChecksum,
  F8_BEFORE_IMAGE_SOURCE,
} from './before-images-writer.js';

const TABLES_TOPOLOGICAL_ORDER: readonly string[] = [
  'notifications',
  'tasks',
  'visit_photos',
  'target_altas',
  'client_buyer_stats_top_sku',
  'client_buyer_stats_top_categoria',
  'client_buyer_stats_window',
  'forecast_point',
  'forecast_subfamilia_output',
  'forecast_config',
  'visits',
  'targets',
  'client_buyer_stats',
  'forecast_run',
  'stock_snapshots',
  'pedido_lineas',
  'pedidos',
  'productos',
  'clientes',
  'vendedores',
];

export interface RollbackSafeOptions {
  runId: string;
  domainLockKey?: string;
  /**
   * R20 Frente D §10 — tolerancia timestamp. SOLO aplicable para
   * operation='test' (tests legacy). Para operations productivas R22
   * exige post_write_checksum en todas las filas y NO cae a timestamp.
   *
   * @deprecated R22: no se usa en path productivo. Mantenido para tests legacy.
   */
  commercialModToleranceMs?: number;
  /**
   * R22 §6 — modo operation. Default 'production'. 'test' habilita el
   * fallback timestamp para rows pre-R22 (back-compat). En PROD nunca
   * se activa el fallback: si post_write_checksum falta, throw.
   */
  mode?: 'production' | 'test';
}

export interface RollbackResult {
  counts: Record<string, number>;
  quarantineCount: number;
  lockHealthy: boolean;
}

export class RollbackFailClosedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RollbackFailClosedError';
  }
}

export class AdvisoryLockLostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdvisoryLockLostError';
  }
}

export class PostWriteChecksumMissingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PostWriteChecksumMissingError';
  }
}

/**
 * Rollback R22 definitivo. NO tiene fallback legacy (excepto mode='test').
 *
 * Pre-condiciones:
 *   - migrations 031 + 033 + 038 aplicadas (tabla + source + R22 cols).
 */
export async function rollbackByRunIdSafe(
  pool: Pool,
  opts: RollbackSafeOptions,
): Promise<RollbackResult> {
  const { runId, domainLockKey } = opts;
  const mode = opts.mode ?? 'production';
  const commercialModToleranceMs = opts.commercialModToleranceMs ?? 2000;
  const result: Record<string, number> = {};
  const quarantineRows: QuarantineRow[] = [];

  // 1. FAIL-CLOSED check: migraciones 031 + 033 + 038 aplicadas.
  const clientCheck = await pool.connect();
  try {
    const avail = await checkBeforeImagesAvailability(clientCheck);
    if (avail === 'missing_table') {
      throw new RollbackFailClosedError(
        'F8 cannot rollback without before-images table. Run migration 031.',
      );
    }
    if (avail === 'missing_source') {
      throw new RollbackFailClosedError(
        'F8 cannot rollback without source column. Run migration 033.',
      );
    }
    if (avail === 'missing_r22_cols') {
      throw new RollbackFailClosedError(
        'F8 cannot rollback without R22 cols (pre_write_row_json/post_write_checksum/operation_sequence). ' +
          'Run migration 038_f8_before_images_post_write_checksum.sql.',
      );
    }
  } finally {
    clientCheck.release();
  }

  // 2. Lee tablas tocadas en el run (filtradas por source F8).
  const { rows: tables } = await pool.query<{ table_name: string }>(
    `SELECT DISTINCT table_name
       FROM migration_before_images
      WHERE run_id = $1::uuid AND source = $2`,
    [runId, F8_BEFORE_IMAGE_SOURCE],
  );
  const tableSet = new Set(tables.map((r) => r.table_name));

  const orderedTables = TABLES_TOPOLOGICAL_ORDER.filter((t) => tableSet.has(t));
  const unknownTables = Array.from(tableSet).filter(
    (t) => !TABLES_TOPOLOGICAL_ORDER.includes(t),
  );
  if (unknownTables.length > 0) {
    orderedTables.push(...unknownTables);
    // eslint-disable-next-line no-console
    console.warn(
      `[rollback-safe R22] Tablas sin orden topologico: ${unknownTables.join(', ')}. ` +
        'Agregar a TABLES_TOPOLOGICAL_ORDER.',
    );
  }

  // 3. Txn SERIALIZABLE (TOCTOU-safe).
  const client = await pool.connect();
  let lockHealthy = true;
  try {
    await client.query('BEGIN');
    await client.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');

    // R22 §6: resolve si tabla tiene updated_at (solo para mode='test' fallback).
    const tableHasUpdatedAt: Record<string, boolean> = {};
    if (mode === 'test') {
      for (const tbl of orderedTables) {
        const { rows: hasUa } = await client.query<{ exists: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM information_schema.columns
              WHERE table_name = $1 AND column_name = 'updated_at'
           ) AS exists`,
          [tbl],
        );
        tableHasUpdatedAt[tbl] = hasUa[0]?.exists === true;
      }
    }

    for (const tbl of orderedTables) {
      let tableCount = 0;

      // R22 §6: lee before-images con MAX(operation_sequence) para obtener el
      // post_write_checksum VIGENTE. En multiples UPSERTs intra-run, el ultimo
      // write determina el checksum esperado del current state.
      //
      // ON CONFLICT DO NOTHING preserva el primer pre_write_row_json (A), pero
      // post_write_checksum + operation_sequence se UPDATE-an en cada finalize.
      const { rows: images } = await client.query<{
        id: string;
        pk_json: Record<string, unknown>;
        before_state: Record<string, unknown> | null;
        pre_write_row_json: Record<string, unknown> | null;
        post_write_checksum: string | null;
        operation_sequence: string | null;
        operation: 'insert' | 'update' | 'delete';
        captured_at: Date | string;
      }>(
        `SELECT id, pk_json, before_state, pre_write_row_json,
                post_write_checksum, operation_sequence::text AS operation_sequence,
                operation, created_at AS captured_at
           FROM migration_before_images
          WHERE run_id = $1::uuid
            AND table_name = $2
            AND source = $3
          ORDER BY id ASC`,
        [runId, tbl, F8_BEFORE_IMAGE_SOURCE],
      );

      for (const img of images) {
        // 3a. Conflicto con otro run F8 mas reciente?
        const { rows: conflicts } = await client.query<{ run_id: string }>(
          `SELECT run_id FROM migration_before_images
            WHERE table_name = $1
              AND pk_json = $2::jsonb
              AND id > $3::bigint
              AND run_id <> $4::uuid
              AND source = $5
            LIMIT 1`,
          [tbl, JSON.stringify(img.pk_json), img.id, runId, F8_BEFORE_IMAGE_SOURCE],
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

        // 3b. R22 §6 — SELECT current row dentro de la txn serializable (TOCTOU-safe).
        const whereClauseChk = buildPkWhere(img.pk_json);
        const { rows: currentRows } = await client.query<Record<string, unknown>>(
          `SELECT * FROM ${tbl} WHERE ${whereClauseChk.sql} LIMIT 1`,
          whereClauseChk.values,
        );
        const currentRow = currentRows[0] ?? null;

        // 3c. R22 §6 — post_write_checksum requerido en modo production.
        if (img.post_write_checksum == null && img.operation !== 'delete') {
          // operation='delete' no tiene post_write_checksum (fila ya no existe).
          // Para insert/update en modo production, exigimos post_write_checksum.
          if (mode === 'production') {
            throw new PostWriteChecksumMissingError(
              `F8 rollback R22 PROD: before-image id=${img.id} (table=${tbl}, pk=${JSON.stringify(
                img.pk_json,
              )}, operation=${img.operation}) tiene post_write_checksum IS NULL. ` +
                'No fallback timestamp disponible en mode=production. ' +
                'Verifica que el writer R22 (finalizePostWriteChecksum) se invoque tras cada UPSERT.',
            );
          }
          // mode='test': fallback timestamp R20 §10 (solo si tabla tiene updated_at).
          const isComm = await legacyTimestampCheck(
            client,
            tbl,
            img.pk_json,
            new Date(img.captured_at as string),
            commercialModToleranceMs,
            tableHasUpdatedAt[tbl] ?? false,
          );
          if (isComm) {
            quarantineRows.push({
              runId,
              sourceSystem: 'firestore',
              entity: tbl,
              sourceDocId: JSON.stringify(img.pk_json),
              reasonCode: 'rollback_conflict',
              reasonDetail: 'commercial_modification_post_f8_timestamp_fallback',
              rawJson: { pk: img.pk_json, operation: img.operation, mode },
            });
            continue;
          }
        }

        // 3d. R22 §6 — compute checksum del current row + compare.
        if (img.operation === 'insert') {
          // Caso Insert F8: F8 creo la fila. post_write_checksum es el estado
          // que F8 escribio. current_row == NULL significa: fila fue borrada
          // post-F8 (comercialmente o por otro proceso) -> no re-insertar
          // (seria resurrect). SKIP silencioso (no es rollback_conflict en el
          // sentido estricto porque no hay que preservar nada).
          //
          // current_row != NULL + checksum match -> F8-inserted intacta -> DELETE.
          // current_row != NULL + checksum mismatch -> fila modificada post-insert
          //   -> QUARANTINE (no borrar algo que fue modificado).
          if (currentRow == null) {
            // Nothing to delete; silent skip.
            continue;
          }
          const currentChecksum = computeRowChecksum(currentRow);
          if (img.post_write_checksum != null && currentChecksum !== img.post_write_checksum) {
            quarantineRows.push({
              runId,
              sourceSystem: 'firestore',
              entity: tbl,
              sourceDocId: JSON.stringify(img.pk_json),
              reasonCode: 'rollback_conflict',
              reasonDetail:
                `commercial_modification_post_f8 (modified_post_capture): operation=insert, ` +
                `expected_post_checksum=${img.post_write_checksum.slice(0, 16)}..., ` +
                `current_checksum=${currentChecksum?.slice(0, 16) ?? 'null'}...`,
              rawJson: {
                pk: img.pk_json,
                operation: img.operation,
                expected_post: img.post_write_checksum,
                current: currentChecksum,
              },
            });
            continue;
          }
          // Checksum match (o modo test sin checksum): DELETE.
          try {
            const delRes = await client.query(
              `DELETE FROM ${tbl} WHERE ${whereClauseChk.sql}`,
              whereClauseChk.values,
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
              reasonDetail: `delete failed: ${msg.slice(0, 200)}`,
              rawJson: { pk: img.pk_json },
            });
            await client.query('ROLLBACK');
            await client.query('BEGIN');
            await client.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
          }
        } else if (img.operation === 'update') {
          // Caso Update F8: F8 cambio valores existentes. pre_write_row_json = A.
          // post_write_checksum = B (estado que F8 escribio).
          // current_row == NULL -> fila fue borrada post-F8 -> QUARANTINE.
          // current_row match B -> intacta -> restaurar A.
          // current_row != B -> cambio comercial -> QUARANTINE.
          if (currentRow == null) {
            quarantineRows.push({
              runId,
              sourceSystem: 'firestore',
              entity: tbl,
              sourceDocId: JSON.stringify(img.pk_json),
              reasonCode: 'rollback_conflict',
              reasonDetail: 'row_deleted_post_f8_update (operation=update, current=null)',
              rawJson: { pk: img.pk_json, operation: img.operation },
            });
            continue;
          }
          const currentChecksum = computeRowChecksum(currentRow);
          if (img.post_write_checksum != null && currentChecksum !== img.post_write_checksum) {
            quarantineRows.push({
              runId,
              sourceSystem: 'firestore',
              entity: tbl,
              sourceDocId: JSON.stringify(img.pk_json),
              reasonCode: 'rollback_conflict',
              reasonDetail:
                `commercial_modification_post_f8 (modified_post_capture): operation=update, ` +
                `expected_post_checksum=${img.post_write_checksum.slice(0, 16)}..., ` +
                `current_checksum=${currentChecksum?.slice(0, 16) ?? 'null'}...`,
              rawJson: {
                pk: img.pk_json,
                operation: img.operation,
                expected_post: img.post_write_checksum,
                current: currentChecksum,
                pre_write_row_json: img.pre_write_row_json,
              },
            });
            continue;
          }
          // checksum match: restaurar pre_write_row_json (A). Si pre es null (no
          // deberia pasar en operation=update R22, pero back-compat), fallback a
          // before_state.
          const restoreState = img.pre_write_row_json ?? img.before_state;
          if (restoreState == null) continue;
          const setCols: string[] = [];
          const setVals: unknown[] = [];
          let idx = whereClauseChk.values.length;
          for (const [col, val] of Object.entries(restoreState)) {
            if (col in img.pk_json) continue;
            idx += 1;
            setCols.push(`${col} = $${idx}`);
            if (val !== null && typeof val === 'object') {
              setVals.push(JSON.stringify(val));
            } else {
              setVals.push(val);
            }
          }
          if (setCols.length === 0) continue;
          const sql = `UPDATE ${tbl} SET ${setCols.join(', ')} WHERE ${whereClauseChk.sql}`;
          const params = [...whereClauseChk.values, ...setVals];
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
              rawJson: { pk: img.pk_json, pre_write_row_json: img.pre_write_row_json },
            });
            await client.query('ROLLBACK');
            await client.query('BEGIN');
            await client.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
          }
        } else {
          // operation === 'delete': F8 borro la fila. pre_write_row_json = A.
          // post_write_checksum IS NULL (fila ya no existe en PG post-F8).
          // current_row == NULL -> F8 dejo borrada -> re-INSERT pre.
          // current_row != NULL -> alguien re-inserto post-F8 -> QUARANTINE.
          if (currentRow != null) {
            quarantineRows.push({
              runId,
              sourceSystem: 'firestore',
              entity: tbl,
              sourceDocId: JSON.stringify(img.pk_json),
              reasonCode: 'rollback_conflict',
              reasonDetail:
                `row_reinserted_post_f8_delete: alguien re-inserto la fila ` +
                `despues del DELETE F8 (pk=${JSON.stringify(img.pk_json)})`,
              rawJson: {
                pk: img.pk_json,
                operation: img.operation,
                current_row_sample_keys: Object.keys(currentRow).slice(0, 10),
              },
            });
            continue;
          }
          const restore = img.pre_write_row_json ?? img.before_state;
          if (restore == null) continue;
          const cols = Object.keys(restore);
          const ph = cols.map((_c, i) => `$${i + 1}`);
          const vals = cols.map((c) => {
            const v = (restore as Record<string, unknown>)[c];
            if (v !== null && typeof v === 'object') return JSON.stringify(v);
            return v;
          });
          const sql = `INSERT INTO ${tbl} (${cols.join(',')}) VALUES (${ph.join(',')})`;
          try {
            const insRes = await client.query(sql, vals);
            tableCount += insRes.rowCount ?? 0;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            quarantineRows.push({
              runId,
              sourceSystem: 'firestore',
              entity: tbl,
              sourceDocId: JSON.stringify(img.pk_json),
              reasonCode: 'rollback_conflict',
              reasonDetail: `re-insert failed: ${msg.slice(0, 200)}`,
              rawJson: { pk: img.pk_json, pre_write_row_json: img.pre_write_row_json },
            });
            await client.query('ROLLBACK');
            await client.query('BEGIN');
            await client.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
          }
        }
      }

      if (tableCount > 0) result[tbl] = tableCount;
    }

    // 4. Advisory lock health check.
    if (domainLockKey) {
      const probeClient = await pool.connect();
      try {
        const { rows: tryR } = await probeClient.query<{ acquired: boolean }>(
          'SELECT pg_try_advisory_lock($1::bigint) AS acquired',
          [domainLockKey],
        );
        const freed = tryR[0]?.acquired === true;
        if (freed) {
          await probeClient.query('SELECT pg_advisory_unlock($1::bigint)', [domainLockKey]);
          lockHealthy = false;
        } else {
          lockHealthy = true;
        }
      } finally {
        probeClient.release();
      }

      if (!lockHealthy) {
        await client.query('ROLLBACK');
        throw new AdvisoryLockLostError(
          `F8 rollback aborted: advisory lock (key=${domainLockKey}) was lost mid-run.`,
        );
      }
    }

    await client.query(
      `INSERT INTO migration_log (run_id, collection, op, severity, message)
       VALUES ($1::uuid, '_run', 'rollback', 'INFO', $2)`,
      [
        runId,
        `rollback R22 OK (mode=${mode}): counts=${JSON.stringify(result)} quarantine=${quarantineRows.length}`,
      ],
    );
    await client.query('COMMIT');
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  } finally {
    client.release();
  }

  if (quarantineRows.length > 0) {
    await flushQuarantineLocal(pool, quarantineRows);
  }

  return {
    counts: result,
    quarantineCount: quarantineRows.length,
    lockHealthy,
  };
}

function buildPkWhere(pkJson: Record<string, unknown>): { sql: string; values: unknown[] } {
  const cols = Object.keys(pkJson);
  const values = cols.map((c) => pkJson[c]);
  const sql = cols.map((c, i) => `${c} = $${i + 1}`).join(' AND ');
  return { sql, values };
}

/**
 * Legacy timestamp check (R20 §10). SOLO en mode='test'.
 * Retorna true si la fila fue modificada post-captura segun updated_at.
 */
async function legacyTimestampCheck(
  client: import('pg').PoolClient,
  tbl: string,
  pkJson: Record<string, unknown>,
  capturedAt: Date,
  toleranceMs: number,
  tableHasUpdatedAt: boolean,
): Promise<boolean> {
  if (!tableHasUpdatedAt) return false;
  const whereClauseChk = buildPkWhere(pkJson);
  const { rows: tsRows } = await client.query<{ updated_at: Date | string | null }>(
    `SELECT updated_at FROM ${tbl} WHERE ${whereClauseChk.sql} LIMIT 1`,
    whereClauseChk.values,
  );
  if (tsRows.length === 0 || tsRows[0]?.updated_at == null) return false;
  const { rows: boundaryRows } = await client.query<{ latest_f8: Date | string }>(
    `SELECT MAX(created_at) AS latest_f8
       FROM migration_before_images
      WHERE table_name = $1
        AND pk_json = $2::jsonb
        AND source = $3`,
    [tbl, JSON.stringify(pkJson), F8_BEFORE_IMAGE_SOURCE],
  );
  const latestF8 =
    boundaryRows[0]?.latest_f8 != null
      ? new Date(boundaryRows[0].latest_f8 as string)
      : capturedAt;
  const updatedAt = new Date(tsRows[0].updated_at as string);
  return updatedAt.getTime() > latestF8.getTime() + toleranceMs;
}

async function flushQuarantineLocal(
  pool: Pool,
  rows: readonly QuarantineRow[],
): Promise<void> {
  if (rows.length === 0) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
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
    try {
      await client.query('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  } finally {
    client.release();
  }
}
