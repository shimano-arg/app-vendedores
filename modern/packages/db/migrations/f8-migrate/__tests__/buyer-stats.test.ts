/**
 * Unit tests para transformer buyer-stats (sin PG).
 *
 * Cubre F.1 (dedupe/fan-out), F.2 (orphan va a quarantine, NO descartado),
 * F.8 (checksum determinista reconciliable).
 */

import { describe, it, expect } from 'vitest';
import { transformBuyerStats, migrateBuyerStats } from '../src/collections/buyer-stats.js';
import { QuarantineBucket } from '../src/quarantine.js';
import { checksumRecords } from '../src/checksum.js';

const FAKE_CLIENTES = new Set(['CARD-0001', 'CARD-0003']);

const FIX_OK = {
  cardCode: 'CARD-0001',
  cardName: 'Cliente Sintético',
  updatedAt: '2026-11-28T06:00:00Z',
  stats_3m: {
    montoTotal: 100,
    montoBruto: 100,
    notasCreditoArs: 0,
    notasCreditoCount: 0,
    facturasCount: 1,
    montoPromedio: 100,
    facturasPorMes: 1,
    topSku: [
      { sku: 'SIM-A', nombre: 'A', qty: 1, monto: 50, pctMonto: 50, categoria: 'X' },
    ],
    topCategoria: [{ categoria: 'X', monto: 50, pctMonto: 50 }],
  },
  stats_6m: {
    montoTotal: 200,
    montoBruto: 200,
    notasCreditoArs: 0,
    notasCreditoCount: 0,
    facturasCount: 2,
    montoPromedio: 100,
    facturasPorMes: 0.33,
    topSku: [],
    topCategoria: [],
  },
};

const FIX_ORPHAN = {
  cardCode: 'CARD-9999-ORPHAN',
  cardName: 'Huérfano',
  updatedAt: '2026-11-28T06:00:00Z',
};

const FIX_BAD = { cardCode: '', cardName: 123 };

describe('buyer-stats transformer', () => {
  it('F.1 fan-out a headers/windows/topSku/topCategoria correcto', () => {
    const q = new QuarantineBucket();
    const r = transformBuyerStats([FIX_OK], { clientesByCardCode: FAKE_CLIENTES }, q, 'run-1', 'fixtures');
    expect(r.headers.length).toBe(1);
    expect(r.windows.length).toBe(2); // 3m + 6m
    expect(r.topSku.length).toBe(1); // solo 3m tiene 1 SKU
    expect(r.topCategoria.length).toBe(1);
    expect(r.headers[0]!.card_code).toBe('CARD-0001');
    expect(r.windows.find((w) => w.window_months === 3)!.monto_total).toBe(100);
  });

  it('F.2 orphan va a quarantine (NO descartado silenciosamente)', () => {
    const q = new QuarantineBucket();
    const r = transformBuyerStats([FIX_OK, FIX_ORPHAN], { clientesByCardCode: FAKE_CLIENTES }, q, 'run-1', 'fixtures');
    expect(r.headers.length).toBe(1); // solo OK
    expect(q.all.length).toBe(1);
    expect(q.all[0]!.reasonCode).toBe('fk_cliente_missing');
    expect(q.all[0]!.sourceDocId).toBe('CARD-9999-ORPHAN');
  });

  it('F.2 zod invalid tambien va a quarantine', () => {
    const q = new QuarantineBucket();
    const r = transformBuyerStats([FIX_BAD], { clientesByCardCode: FAKE_CLIENTES }, q, 'run-1', 'fixtures');
    expect(r.headers.length).toBe(0);
    expect(q.all.length).toBe(1);
    expect(q.all[0]!.reasonCode).toBe('zod_invalid');
  });

  it('F.8 checksum determinista entrada/salida', async () => {
    const q = new QuarantineBucket();
    const writer = {
      upsertHeader: async () => {},
      upsertWindows: async () => {},
      upsertTopSku: async () => {},
      upsertTopCategoria: async () => {},
    };
    const res1 = await migrateBuyerStats([FIX_OK], { clientesByCardCode: FAKE_CLIENTES }, writer, q, {
      commit: false, runId: 'run-1', sourceSystem: 'fixtures',
    });
    const q2 = new QuarantineBucket();
    const res2 = await migrateBuyerStats([FIX_OK], { clientesByCardCode: FAKE_CLIENTES }, writer, q2, {
      commit: false, runId: 'run-2', sourceSystem: 'fixtures',
    });
    expect(res1.checksumIn).toBe(res2.checksumIn);
    expect(res1.checksumOutHeader).toBe(res2.checksumOutHeader);
    // checksumRecords directo:
    const direct = checksumRecords([{ card_code: 'CARD-0001', card_name: 'Cliente Sintético' }], ['card_code', 'card_name']);
    expect(direct).toBe(res1.checksumOutHeader);
  });
});
