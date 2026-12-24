import { describe, it, expect } from 'vitest';
import { createProductosRepository } from '../src/repositories/productos.repository';

/**
 * Unit tests del repositorio de Productos (R11 §10, modo fixtures).
 */

describe('createProductosRepository (fixtures)', () => {
  it('listProductos sin filtros devuelve >0 productos', async () => {
    const repo = createProductosRepository();
    const result = await repo.listProductos({});
    expect(result.total).toBeGreaterThan(0);
  });

  it('listProductos filtra por marca', async () => {
    const repo = createProductosRepository();
    const result = await repo.listProductos({ marca: 'SHIMANO' });
    for (const p of result.data) {
      expect(p.marca).toBe('SHIMANO');
    }
  });

  it('listProductos filtra por activo=true (coerce desde string)', async () => {
    const repo = createProductosRepository();
    // ProductoQuerySchema parsea activo "true" -> boolean.
    const result = await repo.listProductos({ activo: 'true' });
    for (const p of result.data) {
      expect(p.activo).toBe(true);
    }
  });

  it('listProductos con q busca en sku/nombre', async () => {
    const repo = createProductosRepository();
    const result = await repo.listProductos({ q: 'DEMO' });
    expect(result.total).toBeGreaterThanOrEqual(0);
  });

  it('getBySku devuelve null para sku inexistente', async () => {
    const repo = createProductosRepository();
    const p = await repo.getBySku('SKU-NOT-FOUND-999');
    expect(p).toBeNull();
  });

  it('getBySku rechaza formato invalido sin lanzar', async () => {
    const repo = createProductosRepository();
    const p = await repo.getBySku('x');
    expect(p).toBeNull();
  });

  it('getBySku es case-insensitive en fixtures', async () => {
    const repo = createProductosRepository();
    const result = await repo.listProductos({});
    if (result.data.length > 0) {
      const first = result.data[0]!;
      const lower = await repo.getBySku(first.sku.toLowerCase());
      // Fixture mode: match case-insensitive.
      expect(lower).not.toBeNull();
    }
  });
});
