import { describe, it, expect } from 'vitest';
import { createVendedoresRepository } from '../src/repositories/vendedores.repository';

/**
 * Unit tests del repositorio de Vendedores (R11 §10, modo fixtures).
 */

describe('createVendedoresRepository (fixtures)', () => {
  it('listAll devuelve los vendedores fixtures', async () => {
    const repo = createVendedoresRepository();
    const vendedores = await repo.listAll();
    expect(vendedores.length).toBeGreaterThan(0);
    // Shape valido (Zod parseo).
    for (const v of vendedores) {
      expect(typeof v.id).toBe('string');
      expect(typeof v.nombre).toBe('string');
      expect(typeof v.activo).toBe('boolean');
    }
  });

  it('getById devuelve null para id inexistente', async () => {
    const repo = createVendedoresRepository();
    const v = await repo.getById('vendedor-999');
    expect(v).toBeNull();
  });

  it('getById devuelve un vendedor existente', async () => {
    const repo = createVendedoresRepository();
    const all = await repo.listAll();
    expect(all.length).toBeGreaterThan(0);
    const first = all[0]!;
    const v = await repo.getById(first.id);
    expect(v).not.toBeNull();
    expect(v!.id).toBe(first.id);
  });

  it('getById rechaza id vacio sin lanzar', async () => {
    const repo = createVendedoresRepository();
    const v = await repo.getById('');
    expect(v).toBeNull();
  });

  it('getById rechaza id > 64 chars sin lanzar', async () => {
    const repo = createVendedoresRepository();
    const v = await repo.getById('x'.repeat(100));
    expect(v).toBeNull();
  });
});
