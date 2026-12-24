import { describe, it, expect } from 'vitest';
import {
  BuyerWindowEnum,
  BuyerWindowStatsSchema,
  BuyerStatsSchema,
  BuyerUpsertSchema,
  BuyerQuerySchema,
  FIXTURE_BUYER_STATS,
} from '../src/index.js';

/**
 * R15 §9 Bloque C (1) — Zod Buyer.
 */

describe('BuyerWindowEnum', () => {
  it('acepta solo 3/6/12/24', () => {
    for (const w of [3, 6, 12, 24] as const) {
      expect(BuyerWindowEnum.parse(w)).toBe(w);
    }
  });
  it('rechaza ventanas invalidas', () => {
    for (const bad of [0, 1, 2, 4, 36, 48, -1]) {
      expect(BuyerWindowEnum.safeParse(bad).success).toBe(false);
    }
  });
});

describe('BuyerWindowStatsSchema', () => {
  const base = () => ({
    windowMonths: 3 as const,
    montoTotal: 100,
    montoBruto: 100,
    notasCreditoArs: 0,
    notasCreditoCount: 0,
    facturasCount: 1,
    montoPromedio: 100,
    primeraCompra: '2026-01-15',
    ultimaCompra: '2026-01-15',
    frecuenciaDias: null,
    facturasPorMes: 0.33,
    diasDesdeUltima: 100,
    topSkus: [],
    topCategorias: [],
  });

  it('parse(valido) OK', () => {
    expect(() => BuyerWindowStatsSchema.parse(base())).not.toThrow();
  });

  it('rechaza fechas invertidas (primera > ultima)', () => {
    const bad = { ...base(), primeraCompra: '2026-05-01', ultimaCompra: '2026-01-01' };
    const r = BuyerWindowStatsSchema.safeParse(bad);
    expect(r.success).toBe(false);
  });

  it('regla v1542: facturasCount=0 exige primera/ultima null', () => {
    const bad = {
      ...base(),
      facturasCount: 0,
      montoTotal: 0,
      montoPromedio: 0,
      primeraCompra: '2026-05-01',
      ultimaCompra: '2026-05-01',
    };
    expect(BuyerWindowStatsSchema.safeParse(bad).success).toBe(false);
  });

  it('frecuencia solo con >= 2 facturas', () => {
    const bad = { ...base(), frecuenciaDias: 15 };
    expect(BuyerWindowStatsSchema.safeParse(bad).success).toBe(false);
  });

  it('topSkus limite 200 (v1351)', () => {
    const many = Array.from({ length: 201 }, (_, i) => ({
      sku: `SKU-${i}`,
      nombre: 'x',
      qty: 1,
      monto: 1,
      pctMonto: 0.5,
      categoria: 'OTRO',
    }));
    const bad = { ...base(), topSkus: many };
    expect(BuyerWindowStatsSchema.safeParse(bad).success).toBe(false);
  });

  it('notasCreditoArs debe ser <= 0', () => {
    const bad = { ...base(), notasCreditoArs: 100 };
    expect(BuyerWindowStatsSchema.safeParse(bad).success).toBe(false);
  });

  it('pctMonto fuera de [0, 100] rechazado en topSkus', () => {
    const bad = {
      ...base(),
      topSkus: [{ sku: 'X', nombre: 'x', qty: 1, monto: 10, pctMonto: 120, categoria: 'A' }],
    };
    expect(BuyerWindowStatsSchema.safeParse(bad).success).toBe(false);
  });
});

describe('BuyerStatsSchema', () => {
  it('parse acepta cada fixture', () => {
    for (const s of FIXTURE_BUYER_STATS) {
      expect(() => BuyerStatsSchema.parse(s)).not.toThrow();
    }
  });

  it('rechaza cardCode vacio', () => {
    const r = BuyerStatsSchema.safeParse({
      ...FIXTURE_BUYER_STATS[0],
      cardCode: '',
    });
    expect(r.success).toBe(false);
  });

  it('lastRunAt null OK', () => {
    const parsed = BuyerStatsSchema.parse({
      ...FIXTURE_BUYER_STATS[0],
      lastRunAt: null,
    });
    expect(parsed.lastRunAt).toBeNull();
  });
});

describe('BuyerUpsertSchema', () => {
  it('rechaza ventanas duplicadas', () => {
    const r = BuyerUpsertSchema.safeParse({
      ...FIXTURE_BUYER_STATS[0],
      windows: [
        FIXTURE_BUYER_STATS[0]!.windows[0]!,
        FIXTURE_BUYER_STATS[0]!.windows[0]!,
      ],
    });
    expect(r.success).toBe(false);
  });

  it('acepta mismo doc con ventanas distintas', () => {
    expect(() => BuyerUpsertSchema.parse(FIXTURE_BUYER_STATS[0]!)).not.toThrow();
  });
});

describe('BuyerQuerySchema', () => {
  it('defaults limit=50 offset=0', () => {
    const q = BuyerQuerySchema.parse({});
    expect(q.limit).toBe(50);
    expect(q.offset).toBe(0);
  });

  it('coerce string → number para numericos', () => {
    const q = BuyerQuerySchema.parse({ minMonto24m: '50000', window: 12 });
    expect(q.minMonto24m).toBe(50000);
    expect(q.window).toBe(12);
  });

  it('rechaza window invalido', () => {
    const r = BuyerQuerySchema.safeParse({ window: 7 });
    expect(r.success).toBe(false);
  });

  it('rechaza limit > 200', () => {
    const r = BuyerQuerySchema.safeParse({ limit: 500 });
    expect(r.success).toBe(false);
  });
});
