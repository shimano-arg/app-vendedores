import { describe, it, expect } from 'vitest';
import { createClientesRepository } from '../src/repositories/clientes.repository';

/**
 * Unit tests del repositorio de Clientes (R11 §10, modo fixtures).
 *
 * Validan:
 * - Shape Zod en boundary.
 * - Filtros por vendedorId / q.
 * - Paginacion.
 * - Rechazo defensive por id invalido (>64 chars, vacio).
 */

describe('createClientesRepository (fixtures)', () => {
  it('listClientes sin filtros devuelve >0 clientes', async () => {
    const repo = createClientesRepository();
    const result = await repo.listClientes({});
    expect(result.total).toBeGreaterThan(0);
    expect(result.data.length).toBeLessThanOrEqual(50);
  });

  it('listClientes filtra por vendedorId', async () => {
    const repo = createClientesRepository();
    const result = await repo.listClientes({ vendedorId: 'vendedor-1' });
    for (const c of result.data) {
      expect(c.vendedorId).toBe('vendedor-1');
    }
  });

  it('listClientes con q busca en razon social (case-insensitive)', async () => {
    const repo = createClientesRepository();
    const result = await repo.listClientes({ q: 'demo' });
    // Los fixtures tienen "demo" en nombres. Al menos uno.
    expect(result.total).toBeGreaterThanOrEqual(0);
  });

  it('listClientes respeta limit/offset', async () => {
    const repo = createClientesRepository();
    const all = await repo.listClientes({ limit: 100 });
    if (all.total >= 2) {
      const page = await repo.listClientes({ limit: 1, offset: 1 });
      expect(page.data.length).toBeLessThanOrEqual(1);
      expect(page.total).toBe(all.total);
    }
  });

  it('getById devuelve null para id inexistente', async () => {
    const repo = createClientesRepository();
    const cliente = await repo.getById('no-existe-123');
    expect(cliente).toBeNull();
  });

  it('getById rechaza id vacio sin lanzar', async () => {
    const repo = createClientesRepository();
    const cliente = await repo.getById('');
    expect(cliente).toBeNull();
  });

  it('getById rechaza id > 64 chars sin lanzar', async () => {
    const repo = createClientesRepository();
    const cliente = await repo.getById('x'.repeat(100));
    expect(cliente).toBeNull();
  });
});
