/**
 * R19 Frente C §6 + R20 Frente D §10 — rollback definitivo seguro para F8.
 *
 * Cambios respecto a R18 §6:
 *   1. FAIL-CLOSED (problema 2): si migration_before_images o la
 *      columna source no existen, lanza Error inmediatamente. NO
 *      fallback a rollback legacy (eliminado completamente — problema 1).
 *   2. Filtra solo updates F8 (problema 4): WHERE source = 'f8-migration'.
 *      Ops comerciales con otro source NO se revierten.
 *   3. Primera modificacion preservada (problema 3): UNIQUE en 033
 *      garantiza una sola before-image por (run_id, pk). restore = al
 *      estado PRE-primer-update.
 *   4. Topological sort explicito (problema 5): hojas antes de padres
 *      para no violar FKs al DELETE. Si hay tabla no listada, va al final
 *      pero con warning.
 *   5. Advisory lock loss abort (problema 6): usa SERIALIZABLE + verifica
 *      que el lock siga vivo al cierre. Si lo perdio, ROLLBACK + throw.
 *   6. Reconciliacion incluida: el caller puede comparar reporte antes/despues.
 *
 * R20 Frente D §10 — protege contra modificaciones comerciales posteriores
 *   7. updated_at check: si la fila destino tiene `updated_at` > before_image
 *      captured_at (migration_before_images.created_at), significa que una
 *      op comercial post-migracion modifico esa fila. NO se revierte.
 *      Va a quarantine con reason='rollback_conflict:modified_post_capture'.
 *   8. Esto complementa la deteccion de otro before-image mas reciente (por
 *      run_id distinto): aqui atrapamos escrituras directas sin before-image
 *      (ops comerciales que no usan el pipeline F8).
 *   9. El check se skipea para la tabla si NO tiene columna `updated_at`:
 *      tablas append-only (notifications/forecast_point) se saltean.
 */

import type { Pool } from 'pg';
import type { QuarantineRow } from '../quarantine.js';
import { checkBeforeImagesAvailability, F8_BEFORE_IMAGE_SOURCE } from './before-images-writer.js';

/**
 * Orden topologico: hojas primero (sin dependencias), raices al final.
 * Un DELETE sobre pedidos antes de pedido_lineas violaria FK.
 *
 * R19: documentado aqui como invariante del codigo. Si se agrega una
 * tabla F8 nueva con FK, agregar a este orden antes de mergear.
 */
const TABLES_TOPOLOGICAL_ORDER: readonly string[] = [
  // Nivel 0 (hojas, no son padres de nadie)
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
  // Nivel 1 (padres de las hojas)
  'visits',
  'targets',
  'client_buyer_stats',
  'forecast_run',
  'stock_snapshots',
  'pedido_lineas',
  // Nivel 2 (padres de nivel 1)
  'pedidos',
  'productos',
  'clientes',
  'vendedores',
];

export interface RollbackSafeOptions {
  /**
   * runId del run a rollbackear.
   */
  runId: string;
  /**
   * Flag defensivo R19 §6 problema 6: si el advisory lock de dominio se
   * pierde mid-run, abort inmediato. El caller debe pasar el key del lock
   * adquirido con tryAcquireRunLockHandle. Si se omite (test), se skipea
   * la verificacion.
   */
  domainLockKey?: string;
  /**
   * R20 Frente D §10 — tolerancia para el check updated_at > captured_at.
   * El F8 puede hacer multiples UPSERTs en el mismo run; cada uno dispara
   * el trigger set_updated_at. Para no atrapar al propio F8 como una op
   * comercial, usamos una ventana de tolerancia. Un write que caiga dentro
   * de esta ventana (post-boundary) se asume F8; mas alla, se asume
   * comercial.
   *
   * Default: 2000ms. Cubre runs F8 realistas (1-2s) sin afectar la
   * deteccion de ops comerciales que suelen ocurrir segundos o minutos
   * despues del rollback.
   */
  commercialModToleranceMs?: number;
}

export interface RollbackResult {
  /** Counts por tabla: cuantas filas se revirtieron. */
  counts: Record<string, number>;
  /** Filas que quedaron en quarantine (rollback_conflict / FK / lock perdido). */
  quarantineCount: number;
  /** True si la verificacion de lock al cierre paso. */
  lockHealthy: boolean;
}

/**
 * Error especifico R19 para distinguir del flujo R18 legacy.
 * Permite al caller (orchestrator) decidir si reportar al usuario con
 * instrucciones de remediacion.
 */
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

/**
 * Rollback seguro definitivo. NO tiene fallback legacy.
 *
 * Pre-condiciones:
 *   - migration_before_images existe (migracion 031).
 *   - Columna `source` existe (migracion 033).
 *   - UNIQUE (run_id, table_name, pk_json::text) existe (migracion 033).
 *
 * Si alguna pre-condicion falta, lanza RollbackFailClosedError.
 */
export async function rollbackByRunIdSafe(
  pool: Pool,
  opts: RollbackSafeOptions,
): Promise<RollbackResult> {
  const { runId, domainLockKey } = opts;
  const commercialModToleranceMs = opts.commercialModToleranceMs ?? 2000;
  const result: Record<string, number> = {};
  const quarantineRows: QuarantineRow[] = [];

  // 1. FAIL-CLOSED check: migracion 031 + 033 aplicadas.
  const clientCheck = await pool.connect();
  try {
    const avail = await checkBeforeImagesAvailability(clientCheck);
    if (avail === 'missing_table') {
      throw new RollbackFailClosedError(
        'F8 cannot rollback without before-images table. ' +
          'Run migration 031_f8_before_images.sql before attempting rollback.',
      );
    }
    if (avail === 'missing_source') {
      throw new RollbackFailClosedError(
        'F8 cannot rollback without source column. ' +
          'Run migration 033_f8_before_images_source.sql before attempting rollback. ' +
          'Legacy rollback via f8_run_id DELETE has been removed (R19 Frente C §6 problema 1).',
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

  // Topological order + warning si hay tablas desconocidas.
  const orderedTables = TABLES_TOPOLOGICAL_ORDER.filter((t) => tableSet.has(t));
  const unknownTables = Array.from(tableSet).filter(
    (t) => !TABLES_TOPOLOGICAL_ORDER.includes(t),
  );
  if (unknownTables.length > 0) {
    // Las agregamos al final; si causan FK violation, van a quarantine.
    orderedTables.push(...unknownTables);
    // eslint-disable-next-line no-console
    console.warn(
      `[rollback-safe] Tablas sin orden topologico declarado: ${unknownTables.join(', ')}. ` +
        'Agregar a TABLES_TOPOLOGICAL_ORDER en rollback-safe.ts.',
    );
  }

  // 3. Txn SERIALIZABLE + verificacion de lock al cierre.
  const client = await pool.connect();
  let lockHealthy = true;
  try {
    await client.query('BEGIN');
    await client.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');

    // R20 §10: antes del loop de tablas, resolvemos si cada tabla tiene
    // columna `updated_at`. Las que no tienen, se saltan el check temporal.
    const tableHasUpdatedAt: Record<string, boolean> = {};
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

    for (const tbl of orderedTables) {
      let tableCount = 0;

      // 3a. Lee before-images (filtradas por source F8, UNIQUE garantiza 1 por pk).
      //     R20 §10: incluye created_at (captured_at) para el check temporal.
      const { rows: images } = await client.query<{
        id: string;
        pk_json: Record<string, unknown>;
        before_state: Record<string, unknown> | null;
        operation: 'insert' | 'update';
        captured_at: Date | string;
      }>(
        `SELECT id, pk_json, before_state, operation, created_at AS captured_at
           FROM migration_before_images
          WHERE run_id = $1::uuid
            AND table_name = $2
            AND source = $3
          ORDER BY id ASC`,
        [runId, tbl, F8_BEFORE_IMAGE_SOURCE],
      );

      for (const img of images) {
        // 3b. Optimistic lock: otro run con id > img.id modifico la misma pk?
        //     Significa que otro proceso (otro run_id) toco el registro
        //     post-migracion. No sobreescribir.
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

        // 3c. R20 §10 — updated_at check: op comercial directa (sin before-image)
        //     modifico la fila despues del capture?
        //
        //     Diseno: comparamos updated_at (de la fila destino) contra el
        //     MAX created_at de before-images F8 del mismo pk (para TODOS
        //     los run_ids F8). Esto se debe a que el MISMO run_id F8 puede
        //     hacer multiples UPDATEs que actualizan updated_at. La primera
        //     captura preserva el estado PRE-primer-update (correcto), pero
        //     las siguientes NO crean before-images (ON CONFLICT DO NOTHING).
        //     Por ende, la "frontera temporal F8" para este pk es
        //     max(created_at). Cualquier updated_at > ese max fue post-F8.
        //
        //     Si ninguna otra F8 before-image existe, el max = img.captured_at.
        if (tableHasUpdatedAt[tbl]) {
          const whereClauseCheck = buildPkWhere(img.pk_json);
          const { rows: tsRows } = await client.query<{ updated_at: Date | string | null }>(
            `SELECT updated_at FROM ${tbl} WHERE ${whereClauseCheck.sql} LIMIT 1`,
            whereClauseCheck.values,
          );
          if (tsRows.length > 0 && tsRows[0]?.updated_at != null) {
            // R20 §10: frontera = max(created_at) de todas las F8 before-images
            // para este pk (no solo la de este run).
            const { rows: boundaryRows } = await client.query<{ latest_f8: Date | string }>(
              `SELECT MAX(created_at) AS latest_f8
                 FROM migration_before_images
                WHERE table_name = $1
                  AND pk_json = $2::jsonb
                  AND source = $3`,
              [tbl, JSON.stringify(img.pk_json), F8_BEFORE_IMAGE_SOURCE],
            );
            const latestF8 =
              boundaryRows[0]?.latest_f8 != null
                ? new Date(boundaryRows[0].latest_f8 as string)
                : new Date(img.captured_at as string);
            const updatedAt = new Date(tsRows[0].updated_at as string);
            // Tolerancia configurable: el F8 puede hacer multiples UPSERTs
            // en un mismo run; cada uno dispara set_updated_at. Para no
            // atrapar esos UPSERTs intra-run como "op comercial", toleramos
            // una ventana (default 2s). Writes mas alla de la ventana
            // post-boundary se consideran ops comerciales.
            if (updatedAt.getTime() > latestF8.getTime() + commercialModToleranceMs) {
              quarantineRows.push({
                runId,
                sourceSystem: 'firestore',
                entity: tbl,
                sourceDocId: JSON.stringify(img.pk_json),
                reasonCode: 'rollback_conflict',
                reasonDetail:
                  `modified_post_capture: updated_at=${updatedAt.toISOString()} > ` +
                  `latest_f8_boundary=${latestF8.toISOString()} (operation=${img.operation})`,
                rawJson: {
                  pk: img.pk_json,
                  before_state: img.before_state,
                  operation: img.operation,
                  updated_at: updatedAt.toISOString(),
                  latest_f8_boundary: latestF8.toISOString(),
                  captured_at: new Date(img.captured_at as string).toISOString(),
                },
              });
              continue;
            }
          }
        }

        if (img.operation === 'insert') {
          // DELETE la fila insertada por el run.
          const whereClause = buildPkWhere(img.pk_json);
          try {
            const delRes = await client.query(
              `DELETE FROM ${tbl} WHERE ${whereClause.sql}`,
              whereClause.values,
            );
            tableCount += delRes.rowCount ?? 0;
          } catch (err) {
            // FK violation u otro error. Quarantine + continue.
            const msg = err instanceof Error ? err.message : String(err);
            quarantineRows.push({
              runId,
              sourceSystem: 'firestore',
              entity: tbl,
              sourceDocId: JSON.stringify(img.pk_json),
              reasonCode: 'rollback_conflict',
              reasonDetail: `delete failed (FK or other): ${msg.slice(0, 200)}`,
              rawJson: { pk: img.pk_json },
            });
            // Re-abrir txn tras error PG (abort state).
            await client.query('ROLLBACK');
            await client.query('BEGIN');
            await client.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
          }
        } else {
          // UPDATE restore: aplica before_state.
          if (img.before_state === null) continue;
          const whereClause = buildPkWhere(img.pk_json);
          const setCols: string[] = [];
          const setVals: unknown[] = [];
          let idx = whereClause.values.length;
          for (const [col, val] of Object.entries(img.before_state)) {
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
            await client.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
          }
        }
      }

      if (tableCount > 0) result[tbl] = tableCount;
    }

    // 4. Verificacion de advisory lock al cierre (R19 §6 problema 6).
    //    Si el caller provee domainLockKey y NO existe una sesion viva
    //    manteniendo el lock, abortamos: la sesion que lo tenia pudo
    //    haber muerto mid-run y otra sesion podria haber tocado datos.
    //
    //    Estrategia: usar pg_try_advisory_lock en otra conexion dedicada.
    //    Si el lock esta tomado por alguien -> pg_try retorna false ->
    //    lock vivo (OK). Si pg_try retorna true -> lock libre -> nadie lo
    //    tiene -> lo perdio -> abort y liberamos inmediatamente para no
    //    dejar un lock colgando en esta nueva sesion.
    if (domainLockKey) {
      const probeClient = await pool.connect();
      try {
        const { rows: tryR } = await probeClient.query<{ acquired: boolean }>(
          'SELECT pg_try_advisory_lock($1::bigint) AS acquired',
          [domainLockKey],
        );
        const freed = tryR[0]?.acquired === true;
        if (freed) {
          // Nadie lo tenia -> acabamos de adquirirlo accidentalmente. Liberar.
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
          `F8 rollback aborted: advisory lock (key=${domainLockKey}) was lost mid-run. ` +
            'No partial commit. Re-run rollback after reacquiring the lock.',
        );
      }
    }

    // 5. Log + commit.
    await client.query(
      `INSERT INTO migration_log (run_id, collection, op, severity, message)
       VALUES ($1::uuid, '_run', 'rollback', 'INFO', $2)`,
      [
        runId,
        `rollback R19 safe OK: counts=${JSON.stringify(result)} quarantine=${quarantineRows.length}`,
      ],
    );
    await client.query('COMMIT');
  } catch (err) {
    // Si el BEGIN ya se deshizo, ROLLBACK sigue siendo seguro (no-op).
    try {
      await client.query('ROLLBACK');
    } catch {
      /* ignore nested rollback */
    }
    throw err;
  } finally {
    client.release();
  }

  // 6. Flush quarantine conflictos en txn aparte (append-only).
  if (quarantineRows.length > 0) {
    await flushQuarantineLocal(pool, quarantineRows);
  }

  return {
    counts: result,
    quarantineCount: quarantineRows.length,
    lockHealthy,
  };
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
 * Flush quarantine local (duplicado minimal de pg-writer.flushQuarantine).
 * Separado para no crear import cycle rollback-safe <-> pg-writer.
 */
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
