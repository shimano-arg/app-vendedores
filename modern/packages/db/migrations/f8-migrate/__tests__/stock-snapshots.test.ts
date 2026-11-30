import { describe, expect, it } from 'vitest';
import { transformStock } from '../src/collections/stock-snapshots.js';

describe('stock-snapshots.ts', () => {
  it('se queda con el snapshot mas reciente por (sku, deposito)', () => {
    const { rows } = transformStock([
      { sku: 'A', deposito: 'D1', libre: 5,  reservado: 0, asOf: '2026-11-01T00:00:00Z' },
      { sku: 'A', deposito: 'D1', libre: 10, reservado: 0, asOf: '2026-11-10T00:00:00Z' },
      { sku: 'A', deposito: 'D2', libre: 7,  reservado: 0, asOf: '2026-11-05T00:00:00Z' },
    ]);
    expect(rows).toHaveLength(2);
    const d1 = rows.find((r) => r.deposito === 'D1');
    expect(d1?.libre).toBe(10);
    const d2 = rows.find((r) => r.deposito === 'D2');
    expect(d2?.libre).toBe(7);
  });

  it('skipea records invalidos (reservado negativo)', () => {
    const { rows, skipped } = transformStock([
      { sku: 'A', deposito: 'D1', libre: 5, reservado: -1, asOf: '2026-11-01T00:00:00Z' },
    ]);
    expect(rows).toHaveLength(0);
    expect(skipped).toHaveLength(1);
  });

  it('acepta libreTransito ausente (default 0)', () => {
    const { rows } = transformStock([
      { sku: 'A', deposito: 'D1', libre: 5, reservado: 0, asOf: '2026-11-01T00:00:00Z' },
    ]);
    expect(rows[0].libre_transito).toBe(0);
  });
});
