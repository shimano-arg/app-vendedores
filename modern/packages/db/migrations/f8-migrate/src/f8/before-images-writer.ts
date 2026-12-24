/**
 * R19 Frente C §6 — writer append-only de before-images.
 * R22 Frente B §6 — checksum POST-write (reemplaza PRE-write de R21/037).
 *
 * Problema R21 (criticado por R22 §6):
 *   row_checksum era sha256(estado PRE-write). El rollback comparaba ese
 *   checksum contra el estado ACTUAL. Pero despues del UPSERT la fila ya
 *   esta en el estado POST-write; current_checksum NUNCA matchea con el
 *   PRE-write checksum. Peor: una modificacion LEGITIMA de F8 (cambiar
 *   valores) se confunde con un cambio comercial posterior.
 *
 * Nuevo diseno R22 (§6):
 *   A = pre_write_row_json: estado PRE-write (para RESTAURAR).
 *   B = post_write_checksum: sha256 del estado POST-write (para VERIFICAR
 *       que current state sigue como F8 lo dejo).
 *   operation_sequence: orden intra-run (ULTIMO post_write_checksum es
 *                                        el vigente en multiples UPSERTs).
 *
 * Flow:
 *   1. SELECT row actual (pre) [dentro txn caller]
 *   2. INSERT backup R22 con pre_write_row_json=pre, post_write_checksum=NULL
 *      (ON CONFLICT DO NOTHING preserva primera captura; operation_sequence
 *       se asigna via counter intra-run).
 *   3. [caller] UPDATE/INSERT real
 *   4. SELECT row actual (post) + compute checksum + UPDATE backup.post_write_checksum
 *      Importante: UPDATE sobre migration_before_images esta permitido SOLO
 *      para rellenar post_write_checksum en la misma txn del write original.
 *      NO viola el append-only del ROW (que sigue siendo la misma fila).
 *   5. Para operation='delete' F8: post_write_checksum IS NULL (fila ya no existe).
 *
 * Multiples UPSERTs intra-run:
 *   - Primer UPSERT crea la before-image con pre A1.
 *   - Segundo UPSERT: ON CONFLICT DO NOTHING; pre A1 preservado.
 *   - Pero el post_write_checksum debe actualizarse al post del ULTIMO write.
 *     Para eso, el writer SIEMPRE hace UPDATE sobre migration_before_images
 *     con el nuevo post_checksum + nuevo operation_sequence (monotonico).
 *   - El rollback usa MAX(operation_sequence) para el checksum vigente.
 */

import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';

/** Marker de source canonico F8. */
export const F8_BEFORE_IMAGE_SOURCE = 'f8-migration' as const;

/**
 * Serializacion canonica para checksum (R22 §6).
 *
 * Reglas:
 *   - keys ordenadas alfabeticamente (recursivo).
 *   - sin whitespace (JSON compacto).
 *   - null preservado.
 *   - Date -> toISOString(); BigInt -> toString(); Buffer -> hex.
 *
 * Deterministico: la misma fila (independiente del orden de keys de PG)
 * produce el mismo checksum.
 */
export function canonicalJsonForChecksum(value: unknown): string {
  return JSON.stringify(normalizeForChecksum(value));
}

function normalizeForChecksum(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  if (Buffer.isBuffer?.(value)) return (value as Buffer).toString('hex');
  if (Array.isArray(value)) return value.map(normalizeForChecksum);
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    const out: Record<string, unknown> = {};
    for (const k of keys) out[k] = normalizeForChecksum(obj[k]);
    return out;
  }
  return value;
}

/** Computa SHA-256 hex del estado de una fila. Null si row es null. */
export function computeRowChecksum(row: Record<string, unknown> | null | undefined): string | null {
  if (row == null) return null;
  const canonical = canonicalJsonForChecksum(row);
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export interface CaptureBeforeImagesParams {
  table: string;
  pkCols: readonly string[];
  rows: readonly Record<string, unknown>[];
  runId: string;
  /** Default: 'f8-migration'. */
  source?: string;
}

/**
 * Chequea la disponibilidad de la tabla y columnas R22.
 *
 * Retorna:
 *   - 'ready': tabla + columna source + columnas R22 (pre_write_row_json,
 *     post_write_checksum, operation_sequence) presentes.
 *   - 'missing_table': migration_before_images no existe.
 *   - 'missing_source': sin columna source (pre-033).
 *   - 'missing_r22_cols': sin columnas R22 (pre-038).
 */
export async function checkBeforeImagesAvailability(
  client: PoolClient,
): Promise<'ready' | 'missing_table' | 'missing_source' | 'missing_r22_cols'> {
  const { rows: hasTbl } = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.tables
        WHERE table_name = 'migration_before_images'
     ) AS exists`,
  );
  if (!hasTbl[0]?.exists) return 'missing_table';

  const { rows: hasSrc } = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_name = 'migration_before_images' AND column_name = 'source'
     ) AS exists`,
  );
  if (!hasSrc[0]?.exists) return 'missing_source';

  // R22 §6: verifica columnas nuevas.
  const { rows: hasR22 } = await client.query<{ exists: boolean }>(
    `SELECT (
       EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_name='migration_before_images' AND column_name='pre_write_row_json')
       AND EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_name='migration_before_images' AND column_name='post_write_checksum')
       AND EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_name='migration_before_images' AND column_name='operation_sequence')
     ) AS exists`,
  );
  if (!hasR22[0]?.exists) return 'missing_r22_cols';
  return 'ready';
}

/**
 * Contador monotonico de operation_sequence por run. Usado para distinguir
 * multiples UPSERTs intra-run. El valor es local al proceso (suficiente porque
 * un run F8 corre en una sola sesion con advisory lock exclusivo).
 */
const RUN_OP_SEQUENCE = new Map<string, bigint>();
function nextOpSequence(runId: string): bigint {
  const prev = RUN_OP_SEQUENCE.get(runId) ?? 0n;
  const next = prev + 1n;
  RUN_OP_SEQUENCE.set(runId, next);
  return next;
}

/**
 * R22 §6 — Captura PRE-write + prepara slot para POST-write.
 *
 * Paso 1 del flow R22: SELECT estado actual + INSERT backup con
 * pre_write_row_json. post_write_checksum queda NULL hasta que el caller
 * invoque finalizePostWriteChecksum.
 *
 * Idempotente intra-run via ON CONFLICT DO NOTHING (preserva primer pre-image).
 *
 * IMPORTANTE: NO escribe la columna legacy `row_checksum` (R21/037). Es
 * explicitamente NULL en R22. Rollback R22 NO consulta row_checksum.
 */
export async function captureBeforeImagesAppendOnly(
  client: PoolClient,
  params: CaptureBeforeImagesParams,
): Promise<void> {
  const { table, pkCols, rows, runId } = params;
  const source = params.source ?? F8_BEFORE_IMAGE_SOURCE;
  if (rows.length === 0) return;

  const availability = await checkBeforeImagesAvailability(client);
  if (availability !== 'ready') {
    throw new Error(
      `F8 cannot capture before-images: ${availability}. Run migrations 031+033+038.`,
    );
  }

  // 1. Resuelve filas existentes.
  const pkValues = rows.map((r) => pkCols.map((c) => r[c]));
  let selectSql: string;
  const selValues: unknown[] = [];
  if (pkCols.length === 1) {
    const placeholders = pkValues.map((_v, i) => `$${i + 1}`);
    selectSql = `SELECT * FROM ${table} WHERE ${pkCols[0]} IN (${placeholders.join(',')})`;
    for (const v of pkValues) selValues.push(v[0]);
  } else {
    const groups = pkValues.map((_v, i) => {
      const start = i * pkCols.length + 1;
      const ph = pkCols.map((_c, ci) => `$${start + ci}`);
      return `(${ph.join(',')})`;
    });
    selectSql = `SELECT * FROM ${table} WHERE (${pkCols.join(',')}) IN (${groups.join(',')})`;
    for (const v of pkValues) selValues.push(...v);
  }
  const { rows: existing } = await client.query<Record<string, unknown>>(selectSql, selValues);

  const existingMap = new Map<string, Record<string, unknown>>();
  for (const r of existing) {
    const pkJson = JSON.stringify(
      Object.fromEntries(pkCols.map((c) => [c, r[c]])),
    );
    existingMap.set(pkJson, r);
  }

  // 2. INSERT backup R22.
  //    - pre_write_row_json = snapshot del estado PRE-write (A).
  //    - post_write_checksum = NULL (se completa en paso 4 via
  //      finalizePostWriteChecksum).
  //    - operation_sequence = contador monotonico intra-run.
  //    - before_state = mismo que pre_write_row_json (mantenido por back-compat).
  //    - row_checksum = NULL (deprecado; R22 no lo usa).
  const insPlaceholders: string[] = [];
  const insVals: unknown[] = [];
  rows.forEach((r, i) => {
    const pkJson = JSON.stringify(
      Object.fromEntries(pkCols.map((c) => [c, r[c]])),
    );
    const prev = existingMap.get(pkJson);
    const beforeState = prev ? JSON.stringify(prev) : null;
    const preWriteRowJson = prev ? JSON.stringify(prev) : null;
    const operation = prev ? 'update' : 'insert';
    const opSeq = nextOpSequence(runId).toString();
    const b = i * 8;
    insPlaceholders.push(
      `($${b + 1}::uuid, $${b + 2}, $${b + 3}::jsonb, $${b + 4}::jsonb, $${b + 5}, $${b + 6}, $${b + 7}::jsonb, $${b + 8}::bigint)`,
    );
    insVals.push(runId, table, pkJson, beforeState, operation, source, preWriteRowJson, opSeq);
  });

  await client.query(
    `INSERT INTO migration_before_images
       (run_id, table_name, pk_json, before_state, operation, source, pre_write_row_json, operation_sequence)
     VALUES ${insPlaceholders.join(',')}
     ON CONFLICT (run_id, table_name, (pk_json::text)) DO NOTHING`,
    insVals,
  );
}

/**
 * R22 §6 — Paso 4 del flow: SELECT row post-write + compute checksum +
 *                            UPDATE backup.post_write_checksum.
 *
 * Debe correr en la MISMA txn que el UPSERT real (atomicidad TOCTOU).
 * Para multiples UPSERTs intra-run del mismo pk, actualiza post_write_checksum
 * al valor del UPSERT actual (es el estado vigente); operation_sequence
 * tambien se actualiza para marcar la ultima escritura.
 */
export async function finalizePostWriteChecksum(
  client: PoolClient,
  params: {
    table: string;
    pkCols: readonly string[];
    rows: readonly Record<string, unknown>[];
    runId: string;
    source?: string;
  },
): Promise<void> {
  const { table, pkCols, rows, runId } = params;
  const source = params.source ?? F8_BEFORE_IMAGE_SOURCE;
  if (rows.length === 0) return;

  // SELECT row post-write.
  const pkValues = rows.map((r) => pkCols.map((c) => r[c]));
  let selectSql: string;
  const selValues: unknown[] = [];
  if (pkCols.length === 1) {
    const placeholders = pkValues.map((_v, i) => `$${i + 1}`);
    selectSql = `SELECT * FROM ${table} WHERE ${pkCols[0]} IN (${placeholders.join(',')})`;
    for (const v of pkValues) selValues.push(v[0]);
  } else {
    const groups = pkValues.map((_v, i) => {
      const start = i * pkCols.length + 1;
      const ph = pkCols.map((_c, ci) => `$${start + ci}`);
      return `(${ph.join(',')})`;
    });
    selectSql = `SELECT * FROM ${table} WHERE (${pkCols.join(',')}) IN (${groups.join(',')})`;
    for (const v of pkValues) selValues.push(...v);
  }
  const { rows: current } = await client.query<Record<string, unknown>>(selectSql, selValues);
  const currentMap = new Map<string, Record<string, unknown>>();
  for (const r of current) {
    const pkJson = JSON.stringify(
      Object.fromEntries(pkCols.map((c) => [c, r[c]])),
    );
    currentMap.set(pkJson, r);
  }

  // UPDATE post_write_checksum + operation_sequence (monotonico) para cada fila.
  for (const r of rows) {
    const pkJson = JSON.stringify(
      Object.fromEntries(pkCols.map((c) => [c, r[c]])),
    );
    const postRow = currentMap.get(pkJson);
    const postChecksum = postRow ? computeRowChecksum(postRow) : null;
    const opSeq = nextOpSequence(runId).toString();
    // UPDATE append-only safe: solo modifica post_write_checksum (NULL -> value)
    // + operation_sequence (monotonico). pre_write_row_json se mantiene (A inmutable).
    await client.query(
      `UPDATE migration_before_images
          SET post_write_checksum = $1,
              operation_sequence = GREATEST(operation_sequence, $2::bigint)
        WHERE run_id = $3::uuid
          AND table_name = $4
          AND pk_json = $5::jsonb
          AND source = $6`,
      [postChecksum, opSeq, runId, table, pkJson, source],
    );
  }
}

/**
 * R22 §6 — Captura DELETE F8.
 *
 * Para operation='delete': captura pre_write_row_json ANTES del DELETE,
 * post_write_checksum queda NULL (no hay fila post). Una fila entera de
 * backup con operation='delete'.
 *
 * IMPORTANTE: debe correr ANTES del DELETE real (mismo txn).
 */
export async function captureBeforeImagesDelete(
  client: PoolClient,
  params: CaptureBeforeImagesParams,
): Promise<void> {
  const { table, pkCols, rows, runId } = params;
  const source = params.source ?? F8_BEFORE_IMAGE_SOURCE;
  if (rows.length === 0) return;

  const availability = await checkBeforeImagesAvailability(client);
  if (availability !== 'ready') {
    throw new Error(
      `F8 cannot capture before-images (delete): ${availability}. Run migrations 031+033+038.`,
    );
  }

  const pkValues = rows.map((r) => pkCols.map((c) => r[c]));
  let selectSql: string;
  const selValues: unknown[] = [];
  if (pkCols.length === 1) {
    const placeholders = pkValues.map((_v, i) => `$${i + 1}`);
    selectSql = `SELECT * FROM ${table} WHERE ${pkCols[0]} IN (${placeholders.join(',')})`;
    for (const v of pkValues) selValues.push(v[0]);
  } else {
    const groups = pkValues.map((_v, i) => {
      const start = i * pkCols.length + 1;
      const ph = pkCols.map((_c, ci) => `$${start + ci}`);
      return `(${ph.join(',')})`;
    });
    selectSql = `SELECT * FROM ${table} WHERE (${pkCols.join(',')}) IN (${groups.join(',')})`;
    for (const v of pkValues) selValues.push(...v);
  }
  const { rows: existing } = await client.query<Record<string, unknown>>(selectSql, selValues);
  const existingMap = new Map<string, Record<string, unknown>>();
  for (const r of existing) {
    const pkJson = JSON.stringify(
      Object.fromEntries(pkCols.map((c) => [c, r[c]])),
    );
    existingMap.set(pkJson, r);
  }

  // INSERT backup con operation='delete': pre NOT NULL, post NULL.
  // Si no hay fila actual (nada que borrar), skip silencioso.
  const insPlaceholders: string[] = [];
  const insVals: unknown[] = [];
  let idx = 0;
  for (const r of rows) {
    const pkJson = JSON.stringify(
      Object.fromEntries(pkCols.map((c) => [c, r[c]])),
    );
    const prev = existingMap.get(pkJson);
    if (!prev) continue; // nothing to delete
    const preJson = JSON.stringify(prev);
    const opSeq = nextOpSequence(runId).toString();
    const b = idx * 8;
    insPlaceholders.push(
      `($${b + 1}::uuid, $${b + 2}, $${b + 3}::jsonb, $${b + 4}::jsonb, 'delete', $${b + 5}, $${b + 6}::jsonb, $${b + 7}::bigint, NULL)`,
    );
    insVals.push(runId, table, pkJson, preJson, source, preJson, opSeq);
    idx += 1;
  }
  if (insPlaceholders.length === 0) return;

  await client.query(
    `INSERT INTO migration_before_images
       (run_id, table_name, pk_json, before_state, operation, source, pre_write_row_json, operation_sequence, post_write_checksum)
     VALUES ${insPlaceholders.join(',')}
     ON CONFLICT (run_id, table_name, (pk_json::text)) DO NOTHING`,
    insVals,
  );
}

/**
 * Reset interno del contador. Solo para tests.
 */
export function __resetRunOpSequenceForTests(runId?: string): void {
  if (runId) RUN_OP_SEQUENCE.delete(runId);
  else RUN_OP_SEQUENCE.clear();
}
