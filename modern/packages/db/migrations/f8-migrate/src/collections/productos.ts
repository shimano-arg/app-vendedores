/**
 * Transform & upsert: product_catalog (Firestore) -> productos (PG).
 *
 * Pure transform aqui; el insert real queda detras de una interfaz Writer
 * para testeabilidad.
 */

import { z } from 'zod';
import { productoFsSchema, type ProductoFs } from '../zod-schemas.js';
import { checksumRecords } from '../checksum.js';

export interface ProductoPg {
  sku: string;
  nombre: string;
  marca: 'SHIMANO' | 'PESCA' | 'BIKE' | 'OTROS' | null;
  familia: string | null;
  subfamilia: string | null;
  precio_lista: number;
  moneda: 'ARS' | 'USD';
  activo: boolean;
}

export interface MigrateProductosWriter {
  upsertMany(rows: ProductoPg[]): Promise<void>;
}

export interface MigrateProductosResult {
  countIn: number;
  countOut: number;
  skippedCount: number;
  warnings: Array<{ sku: string | undefined; reason: string }>;
  checksumIn: string;
  checksumOut: string;
}

export function transformProductos(records: unknown[]): {
  rows: ProductoPg[];
  skipped: Array<{ sku: string | undefined; reason: string }>;
  rawValidated: ProductoFs[];
} {
  const rows: ProductoPg[] = [];
  const skipped: Array<{ sku: string | undefined; reason: string }> = [];
  const rawValidated: ProductoFs[] = [];

  for (const rec of records) {
    const parsed = productoFsSchema.safeParse(rec);
    if (!parsed.success) {
      const sku =
        typeof rec === 'object' && rec !== null && 'sku' in rec
          ? String((rec as Record<string, unknown>).sku)
          : undefined;
      skipped.push({ sku, reason: flatZodErr(parsed.error) });
      continue;
    }
    const p = parsed.data;
    rawValidated.push(p);

    const marca = p.marca ?? null;
    const marcaNormalized =
      marca && ['SHIMANO', 'PESCA', 'BIKE', 'OTROS'].includes(marca) ? marca : marca ? 'OTROS' : null;

    rows.push({
      sku: p.sku,
      nombre: p.nombre,
      marca: marcaNormalized,
      familia: p.familia ?? null,
      subfamilia: p.subfamilia ?? null,
      precio_lista: p.precio_lista,
      moneda: p.moneda ?? 'ARS',
      activo: p.activo ?? true,
    });
  }

  return { rows, skipped, rawValidated };
}

export async function migrateProductos(
  records: unknown[],
  writer: MigrateProductosWriter,
  options: { commit: boolean },
): Promise<MigrateProductosResult> {
  const { rows, skipped, rawValidated } = transformProductos(records);
  const checksumIn = checksumRecords(rawValidated as unknown as Array<Record<string, unknown>>, [
    'sku',
    'nombre',
    'precio_lista',
  ]);
  const checksumOut = checksumRecords(
    rows as unknown as Array<Record<string, unknown>>,
    ['sku', 'nombre', 'precio_lista'],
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
