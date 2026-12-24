import { describe, it, expect } from 'vitest';
import { createCatalogRepository } from '../src/repositories/catalog.repository';
import { ProductoQuerySchema } from '@shimano/shared';

/**
 * Tests del repositorio Catalogo en modo fixture (sin Postgres).
 * Verifica contrato de salida (Zod-safe), paginacion, filtros.
 */

const repo = createCatalogRepository(); // modo fixture

describe('catalog.repository (fixture mode)', () => {
  it('listProductos devuelve data + total', async () => {
    const query = ProductoQuerySchema.parse({});
    const res = await repo.listProductos(query);
    expect(res.total).toBeGreaterThan(0);
    expect(res.data.length).toBeLessThanOrEqual(res.total);
    for (const p of res.data) {
      expect(typeof p.sku).toBe('string');
      expect(typeof p.nombre).toBe('string');
      expect(typeof p.precioLista).toBe('number');
    }
  });

  it('filtra por marca SHIMANO', async () => {
    const query = ProductoQuerySchema.parse({ marca: 'SHIMANO' });
    const res = await repo.listProductos(query);
    expect(res.data.length).toBeGreaterThan(0);
    for (const p of res.data) {
      expect(p.marca).toBe('SHIMANO');
    }
  });

  it('filtra por activo=false', async () => {
    const query = ProductoQuerySchema.parse({ activo: 'false' });
    const res = await repo.listProductos(query);
    expect(res.data.length).toBeGreaterThan(0);
    for (const p of res.data) {
      expect(p.activo).toBe(false);
    }
  });

  it('busqueda q=Reel', async () => {
    const query = ProductoQuerySchema.parse({ q: 'reel' });
    const res = await repo.listProductos(query);
    expect(res.data.some((p) => p.sku === 'SKU-DEMO-001')).toBe(true);
  });

  it('paginacion respeta limit/offset', async () => {
    const q1 = ProductoQuerySchema.parse({ limit: '2', offset: '0' });
    const q2 = ProductoQuerySchema.parse({ limit: '2', offset: '2' });
    const r1 = await repo.listProductos(q1);
    const r2 = await repo.listProductos(q2);
    expect(r1.data.length).toBeLessThanOrEqual(2);
    expect(r2.data.length).toBeLessThanOrEqual(2);
    // Sin overlap
    const ids1 = new Set(r1.data.map((p) => p.sku));
    for (const p of r2.data) {
      expect(ids1.has(p.sku)).toBe(false);
    }
  });

  it('getBySku case-insensitive', async () => {
    const a = await repo.getBySku('SKU-DEMO-001');
    const b = await repo.getBySku('sku-demo-001');
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a?.sku).toBe(b?.sku);
  });

  it('getBySku devuelve null si no existe', async () => {
    const r = await repo.getBySku('SKU-NOT-FOUND-XYZ');
    expect(r).toBeNull();
  });
});
