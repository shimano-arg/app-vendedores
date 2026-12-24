/**
 * R24 P9 — BackorderRepository unit tests.
 *
 * El fixture seed (FIXTURE_BACKORDERS) se removio en R24 P9: la fuente
 * de verdad es la tabla PG `backorder_items` (migration 012). El seed
 * sintetico vive en seed-dev-full.ts (~300 BO items).
 *
 * El Map in-memory se preserva como side-channel para flujos
 * transaccionales (pedidos-tx.repository.ts) que todavia operan sin
 * db inyectado. `_fixtureAdd` / `_fixtureReset` siguen disponibles
 * para los tests de BO/ASIG FIFO.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  createBackorderRepository,
  type BackorderRecord,
} from '../src/repositories/backorder.repository.js';

describe('BackorderRepository (fixture-less, R24 P9)', () => {
  let repo: ReturnType<typeof createBackorderRepository>;
  beforeEach(() => {
    repo = createBackorderRepository();
    repo._fixtureReset();
  });

  it('listByPedido vacío cuando no hay BOs (fixture map limpio)', async () => {
    const list = await repo.listByPedido('nope');
    expect(list).toEqual([]);
  });

  it('_fixtureAdd + listByPedido sigue funcionando para tests BO/ASIG', async () => {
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

  it('_fixtureSeed queda vacio (R24 P9: ya no hay BO demo hardcoded)', async () => {
    repo._fixtureSeed();
    const list = await repo.listByPedido('pedido-fx-001');
    expect(list.length).toBe(0);
  });
});
