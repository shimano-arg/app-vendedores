/**
 * Transform & upsert: client_buyer_stats/{cardCode} -> 4 tablas PG.
 *
 * Fan-out:
 *   1. client_buyer_stats           (1 fila per doc, PK=card_code)
 *   2. client_buyer_stats_window    (4 filas per doc, PK=(card_code, window_months))
 *   3. client_buyer_stats_top_sku   (hasta 200 filas per ventana)
 *   4. client_buyer_stats_top_categoria (N filas per ventana)
 *
 * El cardCode debe existir en clientes (FK) — si no, quarantine.
 */

import { z } from 'zod';
import { buyerStatsFsSchema, type BuyerStatsFs, type BuyerWindowStatsFs } from '../zod-schemas.js';
import { checksumRecords } from '../checksum.js';
import { QuarantineBucket } from '../quarantine.js';

export interface BuyerStatsPg {
  card_code: string;
  card_name: string | null;
  provincia: string | null;
  localidad: string | null;
  direccion: string | null;
  last_run_at: string | null; // ISO
  legacy_firestore_id: string;
  source_updated_at: string | null;
}

export interface BuyerWindowPg {
  card_code: string;
  window_months: 3 | 6 | 12 | 24;
  monto_total: number;
  monto_bruto: number;
  notas_credito_ars: number;
  notas_credito_count: number;
  facturas_count: number;
  monto_promedio: number;
  primera_compra: string | null; // YYYY-MM-DD
  ultima_compra: string | null;
  frecuencia_dias: number | null;
  facturas_por_mes: number;
  dias_desde_ultima: number | null;
}

export interface BuyerTopSkuPg {
  card_code: string;
  window_months: 3 | 6 | 12 | 24;
  rank_pos: number;
  sku: string;
  nombre: string;
  qty: number;
  monto: number;
  pct_monto: number;
  categoria: string;
}

export interface BuyerTopCategoriaPg {
  card_code: string;
  window_months: 3 | 6 | 12 | 24;
  rank_pos: number;
  categoria: string;
  monto: number;
  pct_monto: number;
}

export interface MigrateBuyerStatsWriter {
  upsertHeader(rows: BuyerStatsPg[]): Promise<void>;
  upsertWindows(rows: BuyerWindowPg[]): Promise<void>;
  upsertTopSku(rows: BuyerTopSkuPg[]): Promise<void>;
  upsertTopCategoria(rows: BuyerTopCategoriaPg[]): Promise<void>;
}

export interface BuyerLookups {
  clientesByCardCode: Set<string>;
}

export interface MigrateBuyerStatsResult {
  countIn: number;
  countOutHeader: number;
  countOutWindows: number;
  countOutTopSku: number;
  countOutTopCategoria: number;
  skippedCount: number;
  checksumIn: string;
  checksumOutHeader: string;
}

const WINDOWS: readonly (3 | 6 | 12 | 24)[] = [3, 6, 12, 24];

export function transformBuyerStats(
  records: unknown[],
  lookups: BuyerLookups,
  quarantine: QuarantineBucket,
  runId: string,
  sourceSystem: 'firestore' | 'fixtures' | 'emulator',
): {
  headers: BuyerStatsPg[];
  windows: BuyerWindowPg[];
  topSku: BuyerTopSkuPg[];
  topCategoria: BuyerTopCategoriaPg[];
  rawValidated: BuyerStatsFs[];
} {
  const headers: BuyerStatsPg[] = [];
  const windows: BuyerWindowPg[] = [];
  const topSku: BuyerTopSkuPg[] = [];
  const topCategoria: BuyerTopCategoriaPg[] = [];
  const rawValidated: BuyerStatsFs[] = [];

  for (const rec of records) {
    const parsed = buyerStatsFsSchema.safeParse(rec);
    if (!parsed.success) {
      quarantine.push({
        runId,
        sourceSystem,
        entity: 'client_buyer_stats',
        sourceDocId: readIdLike(rec, 'cardCode'),
        reasonCode: 'zod_invalid',
        reasonDetail: flatZodErr(parsed.error),
        rawJson: rec,
      });
      continue;
    }
    const b = parsed.data;

    if (!lookups.clientesByCardCode.has(b.cardCode)) {
      quarantine.push({
        runId,
        sourceSystem,
        entity: 'client_buyer_stats',
        sourceDocId: b.cardCode,
        reasonCode: 'fk_cliente_missing',
        reasonDetail: `cardCode ${b.cardCode} no existe en clientes`,
        rawJson: rec,
      });
      continue;
    }

    rawValidated.push(b);

    headers.push({
      card_code: b.cardCode,
      card_name: b.cardName ?? null,
      provincia: b.provincia ?? null,
      localidad: b.localidad ?? null,
      direccion: b.direccion ?? null,
      last_run_at: toIsoOrNull(b.lastRunAt ?? null),
      legacy_firestore_id: b.cardCode,
      source_updated_at: toIsoOrNull(b.updatedAt ?? null),
    });

    for (const win of WINDOWS) {
      const stats = (b as unknown as Record<string, BuyerWindowStatsFs | undefined>)[`stats_${win}m`];
      if (!stats) continue;

      windows.push({
        card_code: b.cardCode,
        window_months: win,
        monto_total: stats.montoTotal,
        monto_bruto: stats.montoBruto,
        notas_credito_ars: stats.notasCreditoArs,
        notas_credito_count: stats.notasCreditoCount,
        facturas_count: stats.facturasCount,
        monto_promedio: stats.montoPromedio,
        primera_compra: stats.primeraCompra ?? null,
        ultima_compra: stats.ultimaCompra ?? null,
        frecuencia_dias: stats.frecuenciaDias ?? null,
        facturas_por_mes: stats.facturasPorMes,
        dias_desde_ultima: stats.diasDesdeUltima ?? null,
      });

      stats.topSku.forEach((s, idx) => {
        topSku.push({
          card_code: b.cardCode,
          window_months: win,
          rank_pos: idx + 1,
          sku: s.sku,
          nombre: s.nombre,
          qty: s.qty,
          monto: s.monto,
          pct_monto: s.pctMonto,
          categoria: s.categoria,
        });
      });

      stats.topCategoria.forEach((c, idx) => {
        topCategoria.push({
          card_code: b.cardCode,
          window_months: win,
          rank_pos: idx + 1,
          categoria: c.categoria,
          monto: c.monto,
          pct_monto: c.pctMonto,
        });
      });
    }
  }

  return { headers, windows, topSku, topCategoria, rawValidated };
}

export async function migrateBuyerStats(
  records: unknown[],
  lookups: BuyerLookups,
  writer: MigrateBuyerStatsWriter,
  quarantine: QuarantineBucket,
  options: {
    commit: boolean;
    runId: string;
    sourceSystem: 'firestore' | 'fixtures' | 'emulator';
  },
): Promise<MigrateBuyerStatsResult> {
  const before = quarantine.countByEntity('client_buyer_stats');
  const { headers, windows, topSku, topCategoria, rawValidated } = transformBuyerStats(
    records,
    lookups,
    quarantine,
    options.runId,
    options.sourceSystem,
  );
  const after = quarantine.countByEntity('client_buyer_stats');

  const checksumIn = checksumRecords(
    rawValidated as unknown as Array<Record<string, unknown>>,
    ['cardCode', 'cardName'],
  );
  const checksumOutHeader = checksumRecords(
    headers as unknown as Array<Record<string, unknown>>,
    ['card_code', 'card_name'],
  );

  if (options.commit) {
    await writer.upsertHeader(headers);
    await writer.upsertWindows(windows);
    await writer.upsertTopSku(topSku);
    await writer.upsertTopCategoria(topCategoria);
  }

  return {
    countIn: records.length,
    countOutHeader: headers.length,
    countOutWindows: windows.length,
    countOutTopSku: topSku.length,
    countOutTopCategoria: topCategoria.length,
    skippedCount: after - before,
    checksumIn,
    checksumOutHeader,
  };
}

function readIdLike(rec: unknown, key: string): string | null {
  if (typeof rec === 'object' && rec !== null && key in rec) {
    const v = (rec as Record<string, unknown>)[key];
    return typeof v === 'string' ? v : null;
  }
  return null;
}

function toIsoOrNull(v: Date | string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

function flatZodErr(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
}
