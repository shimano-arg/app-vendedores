/**
 * Transform & upsert: cartera_vendor (+ roles) -> vendedores (PG).
 * Nunca inferir email desde displayName (feedback Mariano).
 */

import { z } from 'zod';
import { vendedorFsSchema, type VendedorFs } from '../zod-schemas.js';
import { checksumRecords } from '../checksum.js';

export interface VendedorPg {
  id: string;
  nombre: string;
  email: string | null;
  zona: string | null;
  activo: boolean;
}

export interface MigrateVendedoresWriter {
  upsertMany(rows: VendedorPg[]): Promise<void>;
}

export interface MigrateVendedoresResult {
  countIn: number;
  countOut: number;
  skippedCount: number;
  warnings: Array<{ id?: string; reason: string }>;
  checksumIn: string;
  checksumOut: string;
}

export function transformVendedores(records: unknown[]): {
  rows: VendedorPg[];
  skipped: Array<{ id?: string; reason: string }>;
  rawValidated: VendedorFs[];
} {
  const rows: VendedorPg[] = [];
  const skipped: Array<{ id?: string; reason: string }> = [];
  const rawValidated: VendedorFs[] = [];
  for (const rec of records) {
    const parsed = vendedorFsSchema.safeParse(rec);
    if (!parsed.success) {
      skipped.push({
        id:
          typeof rec === 'object' && rec !== null && 'id' in rec
            ? String((rec as Record<string, unknown>).id)
            : undefined,
        reason: flatZodErr(parsed.error),
      });
      continue;
    }
    const v = parsed.data;
    rawValidated.push(v);
    rows.push({
      id: v.id,
      nombre: v.nombre,
      email: v.email ?? null,
      zona: v.zona ?? null,
      activo: v.activo ?? true,
    });
  }
  return { rows, skipped, rawValidated };
}

export async function migrateVendedores(
  records: unknown[],
  writer: MigrateVendedoresWriter,
  options: { commit: boolean },
): Promise<MigrateVendedoresResult> {
  const { rows, skipped, rawValidated } = transformVendedores(records);
  const checksumIn = checksumRecords(
    rawValidated as unknown as Array<Record<string, unknown>>,
    ['id', 'nombre'],
  );
  const checksumOut = checksumRecords(
    rows as unknown as Array<Record<string, unknown>>,
    ['id', 'nombre'],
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

function flatZodErr(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
}
