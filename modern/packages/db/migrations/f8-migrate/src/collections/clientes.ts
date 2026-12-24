/**
 * Transform & upsert: client_master + sap_clients -> clientes (PG).
 * Dedup por cardCode: gana el updatedAt mas reciente.
 */

import { z } from 'zod';
import { clienteFsSchema, type ClienteFs } from '../zod-schemas.js';
import { checksumRecords } from '../checksum.js';

export interface ClientePg {
  id: string;
  card_code: string | null;
  razon_social: string;
  cuit: string | null;
  provincia: string | null;
  localidad: string | null;
  vendedor_id: string | null;
}

export interface MigrateClientesWriter {
  upsertMany(rows: ClientePg[]): Promise<void>;
}

export interface MigrateClientesResult {
  countIn: number;
  countOut: number;
  skippedCount: number;
  warnings: Array<{ id?: string; reason: string }>;
  checksumIn: string;
  checksumOut: string;
}

export function transformClientes(records: unknown[]): {
  rows: ClientePg[];
  skipped: Array<{ id?: string; reason: string }>;
  rawValidated: ClienteFs[];
} {
  const skipped: Array<{ id?: string; reason: string }> = [];
  const validated: ClienteFs[] = [];

  for (const rec of records) {
    const parsed = clienteFsSchema.safeParse(rec);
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
    validated.push(parsed.data);
  }

  // Dedup por cardCode: gana el updatedAt mas reciente.
  const byCardCode = new Map<string, ClienteFs>();
  const noCardCode: ClienteFs[] = [];
  for (const c of validated) {
    if (c.cardCode) {
      const prev = byCardCode.get(c.cardCode);
      if (!prev) {
        byCardCode.set(c.cardCode, c);
      } else {
        const pt = toDate(prev.updatedAt);
        const nt = toDate(c.updatedAt);
        if (nt && (!pt || nt > pt)) {
          byCardCode.set(c.cardCode, c);
          skipped.push({ id: prev.id, reason: `dedup: ganador ${c.id} por updatedAt` });
        } else {
          skipped.push({ id: c.id, reason: `dedup: perdedor vs ${prev.id}` });
        }
      }
    } else {
      noCardCode.push(c);
    }
  }

  const winners = [...byCardCode.values(), ...noCardCode];

  const rows: ClientePg[] = winners.map((c) => ({
    id: c.id,
    card_code: c.cardCode ?? null,
    razon_social: c.razonSocial || c.cardCode || c.id,
    cuit: normalizeCuit(c.cuit ?? null),
    provincia: c.provincia ?? null,
    localidad: c.localidad ?? null,
    vendedor_id: c.vendedorId ?? null,
  }));

  return { rows, skipped, rawValidated: validated };
}

export async function migrateClientes(
  records: unknown[],
  writer: MigrateClientesWriter,
  options: { commit: boolean },
): Promise<MigrateClientesResult> {
  const { rows, skipped, rawValidated } = transformClientes(records);
  const checksumIn = checksumRecords(
    rawValidated as unknown as Array<Record<string, unknown>>,
    ['id', 'cardCode', 'razonSocial'],
  );
  const checksumOut = checksumRecords(
    rows as unknown as Array<Record<string, unknown>>,
    ['id', 'card_code', 'razon_social'],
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

function normalizeCuit(raw: string | null): string | null {
  if (raw === null) return null;
  const digits = raw.replace(/[^0-9]/g, '');
  if (digits.length !== 11) return null;
  return digits;
}

function toDate(v: Date | string | null | undefined): Date | null {
  if (!v) return null;
  if (v instanceof Date) return v;
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d : null;
}

function flatZodErr(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
}
