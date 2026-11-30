import { describe, it, expect, beforeEach } from 'vitest';
import { createBackorderRepository, type BackorderRecord } from '../src/repositories/backorder.repository.js';

describe('BackorderRepository (fixture mode)', () => {
  let repo: ReturnType<typeof createBackorderRepository>;
  beforeEach(() => {
    repo = createBackorderRepository();
    repo._fixtureReset();
  });

  it('listByPedido vacío cuando no hay BOs', async () => {
    const list = await repo.listByPedido('nope');
    expect(list).toEqual([]);
  });

  it('_fixtureAdd + listByPedido', async () => {
    const rec: BackorderRecord = {
      id: 'bo-1',
      pedidoId: 'p-1',
      pedidoLineaId: 'l-1',
      sku: 'SKU-DEMO-001',
      qtyPendiente: 5,
      qtyCumplida: 0,
      createdAt: new Date().toISOString(),
      resolvedAt: null,
    };
    repo._fixtureAdd(rec);
    const list = await repo.listByPedido('p-1');
    expect(list).toHaveLength(1);
    expect(list[0]!.id).toBe('bo-1');
  });

  it('listOpenBySku filtra resolvedAt=null', async () => {
    repo._fixtureAdd({
      id: 'bo-open',
      pedidoId: 'p',
      pedidoLineaId: 'l',
      sku: 'SKU-X',
      qtyPendiente: 1,
      qtyCumplida: 0,
      createdAt: new Date().toISOString(),
      resolvedAt: null,
    });
    repo._fixtureAdd({
      id: 'bo-closed',
      pedidoId: 'p',
      pedidoLineaId: 'l',
      sku: 'SKU-X',
      qtyPendiente: 1,
      qtyCumplida: 1,
      createdAt: new Date().toISOString(),
      resolvedAt: new Date().toISOString(),
    });
    const list = await repo.listOpenBySku('SKU-X');
    expect(list).toHaveLength(1);
    expect(list[0]!.id).toBe('bo-open');
  });

  it('_fixtureSeed carga BOs de fixtures iniciales', async () => {
    repo._fixtureSeed();
    const list = await repo.listByPedido('pedido-fx-001');
    expect(list.length).toBeGreaterThan(0);
  });
});
