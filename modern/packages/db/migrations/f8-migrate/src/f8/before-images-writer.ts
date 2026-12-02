/**
 * R19 Frente C §6 — writer append-only de before-images.
 *
 * Problema 3 (R18 §6 solucion parcial):
 *   Multiples UPDATES del mismo run_id sobre el mismo registro dejaban
 *   N before-images. El rollback de-duplica eligiendo "la mas vieja",
 *   pero la logica dependia del orden de insercion. R19 refuerza:
 *
 *   - UNIQUE (run_id, table_name, pk_json) via migracion 033.
 *   - INSERT ... ON CONFLICT DO NOTHING: la PRIMERA before-image
 *     capturada por (run_id, pk) es la unica que persiste. Preserva
 *     el estado PRE-primer-update genuino.
 *
 * Problema 4:
 *   source TEXT NOT NULL discrimina writes F8 vs otras fuentes. El
 *   writer F8 marca source='f8-migration'.
 *
 * Append-only garantizado:
 *   - NO UPDATE/DELETE sobre migration_before_images.
 *   - Captura DENTRO de la txn del UPSERT (atomicidad: both commit
 *     or both rollback).
 */

import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';

/** Marker de source canonico F8. */
export const F8_BEFORE_IMAGE_SOURCE = 'f8-migration' as const;

/**
 * R21 §7 — serializacion canonica para checksum.
 *
 * Reglas:
 *   - keys ordenadas alfabeticamente (recursivo).
 *   - sin whitespace (JSON compacto).
 *   - null preservado (JSON.stringify(null) === 'null').
 *   - fechas convertidas via toISOString() si traen el metodo (pg devuelve Date).
 *   - buffers / tipos no serializables: fallback a String(value) para no explotar.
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
  if (Array.isArray(value)) return value.map(normalizeForChecksum);
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    const out: Record<string, unknown> = {};
    for (const k of keys) out[k] = normalizeForChecksum(obj[k]);
    return out;
  }
  // string | number | boolean
  return value;
}

/**
 * Computa SHA-256 hex del estado de una fila usando JSON canonico.
 * Export separado para que tests y rollback usen la misma logica.
 */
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
  /**
   * Default: 'f8-migration'. Exposed para tests que simulan ops de
   * otras fuentes y verifican que el rollback filtra por source.
   */
  source?: string;
}

/**
 * Captura el estado previo de las filas que van a ser escritas.
 *
 * Invariantes:
 *   1. Se corre DENTRO de la txn del caller (misma PoolClient).
 *   2. Append-only via INSERT ... ON CONFLICT DO NOTHING.
 *   3. Primera captura por (run_id, table, pk) persiste.
 *      Capturas siguientes del MISMO run se ignoran (DO NOTHING):
 *      el estado PRE-primer-update ya fue preservado.
 *
 * Fail-closed:
 *   - Si la tabla migration_before_images no existe, lanza. Caller
 *     decide si abortar la migracion entera (comportamiento R19) o
 *     saltar la captura (comportamiento legacy R18, ya ELIMINADO).
 */
export async function captureBeforeImagesAppendOnly(
  client: PoolClient,
  params: CaptureBeforeImagesParams,
): Promise<void> {
  const { table, pkCols, rows, runId } = params;
  const source = params.source ?? F8_BEFORE_IMAGE_SOURCE;
  if (rows.length === 0) return;

  // Pre-check: tabla existe. Fail-closed.
  const { rows: hasTbl } = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.tables
        WHERE table_name = 'migration_before_images'
     ) AS exists`,
  );
  if (!hasTbl[0]?.exists) {
    throw new Error(
      'F8 cannot capture before-images: table "migration_before_images" does not exist. ' +
        'Run migration 031_f8_before_images.sql + 033_f8_before_images_source.sql before migrating.',
    );
  }

  // 1. Resuelve filas existentes (para marcar operation='update' con estado previo).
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

  // 2. Detecta si la columna row_checksum existe (R21 §7, migracion 037).
  //    Si la migracion 037 no esta aplicada, back-compat: omitimos el valor
  //    y el rollback cae al check timestamp R20 §10.
  const { rows: hasChecksumCol } = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_name = 'migration_before_images' AND column_name = 'row_checksum'
     ) AS exists`,
  );
  const checksumColPresent = hasChecksumCol[0]?.exists === true;

  // 3. Construye INSERT append-only.
  //    INSERT ... ON CONFLICT (run_id, table_name, (pk_json::text)) DO NOTHING
  //    garantiza que solo la PRIMERA captura por (run_id, pk) persista.
  const insPlaceholders: string[] = [];
  const insVals: unknown[] = [];
  rows.forEach((r, i) => {
    const pkJson = JSON.stringify(
      Object.fromEntries(pkCols.map((c) => [c, r[c]])),
    );
    const prev = existingMap.get(pkJson);
    const beforeState = prev ? JSON.stringify(prev) : null;
    const operation = prev ? 'update' : 'insert';
    // R21 §7: checksum sobre el estado PRE-write (null para operation=insert).
    const rowChecksum = prev ? computeRowChecksum(prev) : null;
    const colsPerRow = checksumColPresent ? 7 : 6;
    const b = i * colsPerRow;
    if (checksumColPresent) {
      insPlaceholders.push(
        `($${b + 1}::uuid, $${b + 2}, $${b + 3}::jsonb, $${b + 4}::jsonb, $${b + 5}, $${b + 6}, $${b + 7})`,
      );
      insVals.push(runId, table, pkJson, beforeState, operation, source, rowChecksum);
    } else {
      insPlaceholders.push(
        `($${b + 1}::uuid, $${b + 2}, $${b + 3}::jsonb, $${b + 4}::jsonb, $${b + 5}, $${b + 6})`,
      );
      insVals.push(runId, table, pkJson, beforeState, operation, source);
    }
  });

  // ON CONFLICT DO NOTHING: si ya existe before-image para (run_id, table, pk_json::text),
  // mantenemos la primera (que es el estado PRE-primer-update genuino).
  const colsList = checksumColPresent
    ? '(run_id, table_name, pk_json, before_state, operation, source, row_checksum)'
    : '(run_id, table_name, pk_json, before_state, operation, source)';
  await client.query(
    `INSERT INTO migration_before_images
       ${colsList}
     VALUES ${insPlaceholders.join(',')}
     ON CONFLICT (run_id, table_name, (pk_json::text)) DO NOTHING`,
    insVals,
  );
}

/**
 * Chequea la disponibilidad de la tabla y la columna source.
 * Usado por rollback-safe para fail-closed.
 *
 * Retorna:
 *   - 'ready': tabla + columna source presentes (migracion 033 aplicada).
 *   - 'missing_table': tabla migration_before_images no existe.
 *   - 'missing_source': tabla existe pero sin columna source (pre-033).
 *     R19 trata esto como fail-closed para evitar rollback de ops no-F8.
 */
export async function checkBeforeImagesAvailability(
  client: PoolClient,
): Promise<'ready' | 'missing_table' | 'missing_source'> {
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
  return 'ready';
}
