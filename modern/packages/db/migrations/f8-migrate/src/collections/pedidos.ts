/**
 * Transform & upsert: pedidos -> pedidos + pedido_lineas (PG).
 * - Soporta shape doble lines[] + subcollection (en fixtures asumimos lines[]).
 * - SKIP pedido si vendorKey no existe o cardCode no matchea cliente.
 * - PK nuevo UUID + legacy_firestore_id para trace.
 */

import { z } from 'zod';
import { pedidoFsSchema, type PedidoFs } from '../zod-schemas.js';
import { checksumRecords } from '../checksum.js';

export interface PedidoPg {
  id: string; // UUID generado o conservado
  legacy_firestore_id: string;
  vendedor_id: string;
  cliente_id: string;
  state: PedidoFs['state'];
  doc_num: number | null;
  notas: string | null;
}

export interface PedidoLineaPg {
  id: string; // UUID
  legacy_firestore_id: string | null;
  pedido_id: string;
  sku: string;
  cantidad: number;
  precio_unitario: number;
  origen: 'app' | 'sap' | 'asig' | null;
}

export interface MigratePedidosWriter {
  upsertHeader(rows: PedidoPg[]): Promise<void>;
  upsertLineas(rows: PedidoLineaPg[]): Promise<void>;
}

export interface Lookups {
  vendedoresById: Set<string>;
  clientesByCardCode: Map<string, string>; // cardCode -> cliente.id
}

export interface MigratePedidosResult {
  countIn: number;
  countOutHeader: number;
  countOutLineas: number;
  skippedCount: number;
  warnings: Array<{ id?: string; reason: string }>;
  checksumIn: string;
  checksumOutHeader: string;
}

export function transformPedidos(
  records: unknown[],
  lookups: Lookups,
  genUuid: () => string,
): {
  headers: PedidoPg[];
  lineas: PedidoLineaPg[];
  skipped: Array<{ id?: string; reason: string }>;
  rawValidated: PedidoFs[];
} {
  const headers: PedidoPg[] = [];
  const lineas: PedidoLineaPg[] = [];
  const skipped: Array<{ id?: string; reason: string }> = [];
  const rawValidated: PedidoFs[] = [];

  for (const rec of records) {
    const parsed = pedidoFsSchema.safeParse(rec);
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
    const p = parsed.data;
    rawValidated.push(p);

    if (!lookups.vendedoresById.has(p.vendorKey)) {
      skipped.push({ id: p.id, reason: `vendorKey ${p.vendorKey} no existe en vendedores` });
      continue;
    }
    const clienteId = lookups.clientesByCardCode.get(p.cardCode);
    if (!clienteId) {
      skipped.push({ id: p.id, reason: `cardCode ${p.cardCode} no matchea cliente` });
      continue;
    }

    const headerId = genUuid();
    headers.push({
      id: headerId,
      legacy_firestore_id: p.id,
      vendedor_id: p.vendorKey,
      cliente_id: clienteId,
      state: p.state,
      doc_num: p.docNum ?? null,
      notas: p.notas ?? null,
    });

    for (const line of p.lines) {
      lineas.push({
        id: genUuid(),
        legacy_firestore_id: null,
        pedido_id: headerId,
        sku: line.sku,
        cantidad: line.qty,
        precio_unitario: line.precioUnit,
        origen: line.origen ?? null,
      });
    }
  }

  return { headers, lineas, skipped, rawValidated };
}

export async function migratePedidos(
  records: unknown[],
  lookups: Lookups,
  writer: MigratePedidosWriter,
  options: { commit: boolean; genUuid: () => string },
): Promise<MigratePedidosResult> {
  const { headers, lineas, skipped, rawValidated } = transformPedidos(
    records,
    lookups,
    options.genUuid,
  );
  const checksumIn = checksumRecords(
    rawValidated as unknown as Array<Record<string, unknown>>,
    ['id', 'vendorKey', 'cardCode', 'state'],
  );
  const checksumOutHeader = checksumRecords(
    headers as unknown as Array<Record<string, unknown>>,
    ['legacy_firestore_id', 'vendedor_id', 'cliente_id', 'state'],
  );

  if (options.commit) {
    await writer.upsertHeader(headers);
    await writer.upsertLineas(lineas);
  }

  return {
    countIn: records.length,
    countOutHeader: headers.length,
    countOutLineas: lineas.length,
    skippedCount: skipped.length,
    warnings: skipped,
    checksumIn,
    checksumOutHeader,
  };
}

function flatZodErr(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
}
