import { describe, expect, it } from 'vitest';
import { transformProductos, migrateProductos } from '../src/collections/productos.js';

describe('productos.ts', () => {
  it('acepta records validos y produce rows mapeados', () => {
    const { rows, skipped } = transformProductos([
      { sku: 'SIM-PRD-001', nombre: 'A', marca: 'SHIMANO', precio_lista: 100 },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      sku: 'SIM-PRD-001',
      nombre: 'A',
      marca: 'SHIMANO',
      precio_lista: 100,
      moneda: 'ARS',
      activo: true,
    });
    expect(skipped).toHaveLength(0);
  });

  it('skipea records invalidos sin romper el batch', () => {
    const { rows, skipped } = transformProductos([
      { sku: 'OK-01', nombre: 'A', precio_lista: 10 },
      { sku: 'bad sku', nombre: '', precio_lista: -1 }, // regex + empty + negative
      { sku: 'OK-02', nombre: 'B', precio_lista: 20 },
    ]);
    expect(rows).toHaveLength(2);
    expect(skipped).toHaveLength(1);
    expect(skipped[0].sku).toBe('bad sku');
  });

  it('migrateProductos no toca writer en dry-run', async () => {
    let upsertCalled = false;
    const writer = {
      upsertMany: async () => {
        upsertCalled = true;
      },
    };
    const res = await migrateProductos(
      [{ sku: 'SIM-PRD-001', nombre: 'A', precio_lista: 10 }],
      writer,
      { commit: false },
    );
    expect(upsertCalled).toBe(false);
    expect(res.countOut).toBe(1);
    expect(res.checksumIn).toMatch(/^[0-9a-f]{64}$/);
  });

  it('migrateProductos invoca writer en commit', async () => {
    let received: unknown[] = [];
    const writer = {
      upsertMany: async (rows: unknown[]) => {
        received = rows;
      },
    };
    await migrateProductos(
      [{ sku: 'SIM-PRD-001', nombre: 'A', precio_lista: 10 }],
      writer,
      { commit: true },
    );
    expect(received).toHaveLength(1);
  });
});
