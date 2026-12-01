/**
 * R19 Frente C §8 — reconciliacion deterministica completa.
 *
 * Compara Firestore (reader) <-> PG (post-write) con:
 *   - counts por entidad.
 *   - checksums sha256 determinisiticos (sort docs -> hash).
 *   - reporta diferencias con path especifico (entidad, deltas, missing ids).
 *   - quarantine automatico en caso de mismatch (al caller le llega el reporte;
 *     si reconciliationFailOnMismatch=true, lanza).
 */

import { createHash } from 'node:crypto';
import type { Pool } from 'pg';

export interface EntityReconciliation {
  entity: string;
  tablePg: string;
  countFs: number;
  countPg: number;
  checksumFs: string;
  checksumPg: string;
  match: boolean;
  /** Ids en FS que faltan en PG. */
  missingInPg?: string[];
  /** Ids en PG que faltan en FS. */
  extraInPg?: string[];
}

export interface ReconciliationReport {
  runId: string;
  entities: EntityReconciliation[];
  totalMismatches: number;
  overallMatch: boolean;
}

/**
 * Checksum deterministico sobre un array de records.
 * - Ordena por `idKey` (sort stable).
 * - Serializa keys en orden alfabetico por record.
 * - Hashea sha256 hex.
 */
export function deterministicChecksum<T extends Record<string, unknown>>(
  records: readonly T[],
  idKey: string,
  fieldKeys: readonly string[],
): string {
  const sorted = [...records].sort((a, b) => {
    const aid = String(a[idKey] ?? '');
    const bid = String(b[idKey] ?? '');
    return aid.localeCompare(bid);
  });
  const hash = createHash('sha256');
  for (const r of sorted) {
    const parts: string[] = [];
    for (const k of fieldKeys) {
      parts.push(safeStr(r[k]));
    }
    hash.update(parts.join('|'));
    hash.update('\n');
  }
  return hash.digest('hex');
}

function safeStr(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'string') return v;
  return JSON.stringify(v);
}

export interface ReconcileEntityArgs {
  entity: string;
  tablePg: string;
  /** Lista de docs leidos desde Firestore (post-transform in-memory, pre-write). */
  fsDocs: readonly Record<string, unknown>[];
  /** Key del id en fsDocs. */
  fsIdKey: string;
  /** Fields a comparar para el checksum. Mismo orden en PG y FS. */
  fieldKeys: readonly string[];
  /** Columna id en PG (default 'id'). */
  pgIdCol?: string;
  /** Filtro adicional PG (ej. WHERE f8_run_id = $1). */
  pgRunIdFilter?: { col: string; value: string };
}

/**
 * Reconciliacion de una entidad.
 *
 * NOTA: comparamos fieldKeys (subset) para no requerir que Firestore y PG
 * tengan exactamente el mismo shape (algunos campos son derivados en PG,
 * ej. UUIDs sinteticos). El caller decide los fields relevantes.
 *
 * Determinismo:
 *   - fsDocs y pgRows se ordenan por id antes del hash.
 *   - fieldKeys se consumen en el mismo orden.
 *   - safeStr normaliza nulls/Date/objects.
 */
export async function reconcileEntity(
  pool: Pool,
  args: ReconcileEntityArgs,
): Promise<EntityReconciliation> {
  const pgIdCol = args.pgIdCol ?? 'id';
  const cols = [pgIdCol, ...args.fieldKeys.filter((k) => k !== pgIdCol)].join(',');
  let sql = `SELECT ${cols} FROM ${args.tablePg}`;
  const vals: unknown[] = [];
  if (args.pgRunIdFilter) {
    sql += ` WHERE ${args.pgRunIdFilter.col} = $1::uuid`;
    vals.push(args.pgRunIdFilter.value);
  }
  const { rows: pgRows } = await pool.query<Record<string, unknown>>(sql, vals);

  const countFs = args.fsDocs.length;
  const countPg = pgRows.length;

  const checksumFs = deterministicChecksum(args.fsDocs, args.fsIdKey, args.fieldKeys);
  // Para PG remappeamos pgIdCol a fsIdKey para que deterministicChecksum encuentre la key.
  const pgRemapped = pgRows.map((r) => {
    const out: Record<string, unknown> = { ...r };
    if (pgIdCol !== args.fsIdKey) out[args.fsIdKey] = r[pgIdCol];
    return out;
  });
  const checksumPg = deterministicChecksum(pgRemapped, args.fsIdKey, args.fieldKeys);

  const match = countFs === countPg && checksumFs === checksumPg;

  let missingInPg: string[] | undefined;
  let extraInPg: string[] | undefined;
  if (!match) {
    const fsIds = new Set(args.fsDocs.map((d) => String(d[args.fsIdKey])));
    const pgIds = new Set(pgRemapped.map((d) => String(d[args.fsIdKey])));
    missingInPg = [...fsIds].filter((i) => !pgIds.has(i)).slice(0, 20);
    extraInPg = [...pgIds].filter((i) => !fsIds.has(i)).slice(0, 20);
  }

  return {
    entity: args.entity,
    tablePg: args.tablePg,
    countFs,
    countPg,
    checksumFs,
    checksumPg,
    match,
    missingInPg,
    extraInPg,
  };
}

/**
 * Reconciliacion global sobre un set de entidades.
 *
 * Si `failOnMismatch=true` y hay mismatch, agrega quarantine y lanza.
 * Si no, retorna el reporte y deja la decision al caller.
 */
export interface ReconcileAllArgs {
  runId: string;
  pool: Pool;
  entities: readonly ReconcileEntityArgs[];
  failOnMismatch?: boolean;
}

export async function reconcileAll(args: ReconcileAllArgs): Promise<ReconciliationReport> {
  const results: EntityReconciliation[] = [];
  for (const ea of args.entities) {
    const r = await reconcileEntity(args.pool, ea);
    results.push(r);
  }
  const mismatches = results.filter((r) => !r.match);
  const report: ReconciliationReport = {
    runId: args.runId,
    entities: results,
    totalMismatches: mismatches.length,
    overallMatch: mismatches.length === 0,
  };

  if (args.failOnMismatch && mismatches.length > 0) {
    // Quarantine automatico: insert 1 row por entidad con mismatch.
    const client = await args.pool.connect();
    try {
      await client.query('BEGIN');
      for (const m of mismatches) {
        await client.query(
          `INSERT INTO migration_quarantine
             (run_id, source_system, entity, source_doc_id, reason_code, reason_detail, raw_json)
           VALUES ($1::uuid, 'fixtures', $2, $3, 'other', $4, $5::jsonb)`,
          [
            args.runId,
            m.entity,
            `reconciliation_mismatch:${m.entity}`,
            `countFs=${m.countFs} countPg=${m.countPg} checksumMatch=${m.checksumFs === m.checksumPg}`,
            JSON.stringify({
              checksumFs: m.checksumFs,
              checksumPg: m.checksumPg,
              missingInPg: m.missingInPg,
              extraInPg: m.extraInPg,
            }),
          ],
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
    throw new ReconciliationMismatchError(
      `F8 reconciliation found ${mismatches.length} entity mismatch(es): ` +
        mismatches.map((m) => m.entity).join(','),
      report,
    );
  }

  return report;
}

export class ReconciliationMismatchError extends Error {
  readonly report: ReconciliationReport;
  constructor(message: string, report: ReconciliationReport) {
    super(message);
    this.name = 'ReconciliationMismatchError';
    this.report = report;
  }
}

/**
 * Formatea el reporte como string legible (para logs / informe).
 */
export function formatReconciliationReport(report: ReconciliationReport): string {
  const lines: string[] = [];
  lines.push(`Reconciliation report runId=${report.runId}`);
  lines.push(`  overallMatch=${report.overallMatch} mismatches=${report.totalMismatches}`);
  for (const e of report.entities) {
    const mark = e.match ? 'OK' : 'MISMATCH';
    lines.push(
      `  [${mark}] ${e.entity} (${e.tablePg}): fs=${e.countFs} pg=${e.countPg} ` +
        `csFS=${e.checksumFs.slice(0, 8)} csPG=${e.checksumPg.slice(0, 8)}`,
    );
    if (!e.match) {
      if (e.missingInPg && e.missingInPg.length > 0) {
        lines.push(`      missingInPg (first 20): ${e.missingInPg.join(',')}`);
      }
      if (e.extraInPg && e.extraInPg.length > 0) {
        lines.push(`      extraInPg (first 20): ${e.extraInPg.join(',')}`);
      }
    }
  }
  return lines.join('\n');
}
