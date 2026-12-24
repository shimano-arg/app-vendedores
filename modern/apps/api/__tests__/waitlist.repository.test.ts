import { describe, it, expect, beforeEach } from 'vitest';
import {
  createWaitlistRepository,
  WaitlistNotFoundError,
  WaitlistAccessDeniedError,
  WaitlistAlreadyMaterializedError,
} from '../src/repositories/waitlist.repository.js';

describe('WaitlistRepository (fixture mode)', () => {
  let repo: ReturnType<typeof createWaitlistRepository>;
  beforeEach(() => {
    repo = createWaitlistRepository();
    repo._fixtureReset();
  });

  it('create devuelve waitlist con items', async () => {
    const w = await repo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      items: [
        { sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 100 },
        { sku: 'SKU-DEMO-002', cantidad: 5, precioUnitario: 50 },
      ],
      notas: 'anotación',
    });
    expect(w.id).toBeTruthy();
    expect(w.items).toHaveLength(2);
    expect(w.materializedAt).toBeNull();
    expect(w.notas).toBe('anotación');
  });

  it('getById devuelve null si no existe', async () => {
    expect(await repo.getById('nope')).toBeNull();
  });

  it('getById devuelve waitlist existente', async () => {
    const w = await repo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      items: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
    });
    const found = await repo.getById(w.id);
    expect(found?.id).toBe(w.id);
  });

  it('listByVendor filtra', async () => {
    await repo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      items: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
    });
    await repo.create({
      vendedorId: 'vendedor-2',
      clienteId: 'cliente-a',
      items: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 1 }],
    });
    const l = await repo.listByVendor('vendedor-1', false);
    expect(l).toHaveLength(1);
    expect(l[0]!.vendedorId).toBe('vendedor-1');
  });

  it('listByVendor admin null → todos', async () => {
    await repo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      items: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
    });
    await repo.create({
      vendedorId: 'vendedor-2',
      clienteId: 'cliente-a',
      items: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 1 }],
    });
    const l = await repo.listByVendor(null, true);
    expect(l.length).toBeGreaterThanOrEqual(2);
  });

  it('listByVendor null non-admin → []', async () => {
    await repo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      items: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
    });
    expect(await repo.listByVendor(null, false)).toEqual([]);
  });

  describe('markMaterialized', () => {
    it('setea materializedPedidoId y materializedAt', async () => {
      const w = await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        items: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
      });
      await repo.markMaterialized(w.id, 'pedido-x', {
        byVendorKey: 'vendedor-1',
        isAdmin: false,
      });
      const updated = await repo.getById(w.id);
      expect(updated?.materializedPedidoId).toBe('pedido-x');
      expect(updated?.materializedAt).toBeTypeOf('string');
    });

    it('vendedor ajeno → WaitlistAccessDeniedError', async () => {
      const w = await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        items: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
      });
      await expect(
        repo.markMaterialized(w.id, 'pedido-x', {
          byVendorKey: 'vendedor-2',
          isAdmin: false,
        }),
      ).rejects.toBeInstanceOf(WaitlistAccessDeniedError);
    });

    it('WaitlistNotFoundError si no existe', async () => {
      await expect(
        repo.markMaterialized('nope', 'p', { byVendorKey: 'vendedor-1', isAdmin: false }),
      ).rejects.toBeInstanceOf(WaitlistNotFoundError);
    });

    it('re-materialize con diferente pedidoId → WaitlistAlreadyMaterializedError', async () => {
      const w = await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        items: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
      });
      await repo.markMaterialized(w.id, 'pedido-1', {
        byVendorKey: 'vendedor-1',
        isAdmin: false,
      });
      await expect(
        repo.markMaterialized(w.id, 'pedido-2', {
          byVendorKey: 'vendedor-1',
          isAdmin: false,
        }),
      ).rejects.toBeInstanceOf(WaitlistAlreadyMaterializedError);
    });

    it('re-materialize con MISMO pedidoId es idempotente', async () => {
      const w = await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        items: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
      });
      await repo.markMaterialized(w.id, 'pedido-same', {
        byVendorKey: 'vendedor-1',
        isAdmin: false,
      });
      await expect(
        repo.markMaterialized(w.id, 'pedido-same', {
          byVendorKey: 'vendedor-1',
          isAdmin: false,
        }),
      ).resolves.not.toThrow();
    });

    it('admin puede materializar cualquier waitlist', async () => {
      const w = await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        items: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
      });
      await expect(
        repo.markMaterialized(w.id, 'p', { byVendorKey: null, isAdmin: true }),
      ).resolves.not.toThrow();
    });
  });
});
