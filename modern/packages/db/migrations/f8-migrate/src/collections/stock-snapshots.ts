/**
 * Transform & upsert: stock_daily_snapshots -> stock_snapshots.
 * Solo el snapshot mas reciente por (sku, deposito).
 */

import { z } from 'zod';
import { stockSnapshotFsSchema, type StockSnapshotFs } from '../zod-schemas.js';
import { checksumRecords } from '../checksum.js';

export interface StockSnapshotPg {
  sku: string;
  deposito: string;
  libre: number;
  reservado: number;
  libre_transito: number;
  as_of: string; // ISO8601
}

export interface MigrateStockWriter {
  upsertMany(rows: StockSnapshotPg[]): Promise<void>;
}

export interface MigrateStockResult {
  countIn: number;
  countOut: number;
  skippedCount: number;
  warnings: Array<{ key?: string; reason: string }>;
  checksumIn: string;
  checksumOut: string;
}

export function transformStock(records: unknown[]): {
  rows: StockSnapshotPg[];
  skipped: Array<{ key?: string; reason: string }>;
  rawValidated: StockSnapshotFs[];
} {
  const validated: StockSnapshotFs[] = [];
  const skipped: Array<{ key?: string; reason: string }> = [];
  for (const rec of records) {
    const parsed = stockSnapshotFsSchema.safeParse(rec);
    if (!parsed.success) {
      skipped.push({ reason: flatZodErr(parsed.error) });
      continue;
    }
    validated.push(parsed.data);
  }

  // Keep most recent per (sku, deposito).
  const byKey = new Map<string, StockSnapshotFs>();
  for (const s of validated) {
    const k = `${s.sku}|${s.deposito}`;
    const prev = byKey.get(k);
    if (!prev) {
      byKey.set(k, s);
    } else {
      const pt = toDate(prev.asOf);
      const nt = toDate(s.asOf);
      if (nt && (!pt || nt > pt)) {
        byKey.set(k, s);
      }
    }
  }

  const rows: StockSnapshotPg[] = [...byKey.values()].map((s) => ({
    sku: s.sku,
    deposito: s.deposito,
    libre: s.libre,
    reservado: s.reservado,
    libre_transito: s.libreTransito ?? 0,
    as_of: toIso(s.asOf),
  }));

  return { rows, skipped, rawValidated: validated };
}

export async function migrateStock(
  records: unknown[],
  writer: MigrateStockWriter,
  options: { commit: boolean },
): Promise<MigrateStockResult> {
  const { rows, skipped, rawValidated } = transformStock(records);
  const checksumIn = checksumRecords(
    rawValidated as unknown as Array<Record<string, unknown>>,
    ['sku', 'deposito', 'libre', 'reservado'],
  );
  const checksumOut = checksumRecords(
    rows as unknown as Array<Record<string, unknown>>,
    ['sku', 'deposito', 'libre', 'reservado'],
  );
  if (options.commit) {
    await writer.upsertMany(rows);
  }
  return {
    countIn: records.length,
    countOut: rows.length,
    skippedCount: skipped.length,
    warnings: skipped,
    checksumIn,
    checksumOut,
  };
}

function toDate(v: Date | string): Date | null {
  if (v instanceof Date) return v;
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d : null;
}

function toIso(v: Date | string): string {
  const d = toDate(v);
  return (d ?? new Date()).toISOString();
}

function flatZodErr(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
}
