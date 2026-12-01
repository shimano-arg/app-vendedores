import { describe, it, expect } from 'vitest';
import {
  allocateFifoIndexFixture,
  planFifoPromotion,
  FifoLock,
  type PedidoLineaBO,
} from '../../src/rules/bo-asig-fifo';

/**
 * R19 Frente B §8.b — FIFO BO→ASIG rule.
 */

function mkLinea(id: string, sku: string, qty: number, fifoIndex: number | null, estado = 'backorder'): PedidoLineaBO {
  return {
    id,
    pedidoId: `p-${id}`,
    sku,
    estado,
    qtyOpen: qty,
    fifoIndex,
    createdAt: '2026-12-01T00:00:00.000Z',
  };
}

describe('bo-asig-fifo rule (R19 §8.b)', () => {
  it('allocateFifoIndex arranca en 1 para un SKU sin BO previo', () => {
    const lineas: PedidoLineaBO[] = [];
    const idx = allocateFifoIndexFixture(lineas, 'SKU-A');
    expect(idx).toBe(1);
  });

  it('allocateFifoIndex monotonico por SKU', () => {
    const lineas = [
      mkLinea('l1', 'SKU-A', 5, 1),
      mkLinea('l2', 'SKU-A', 3, 2, 'confirmed'),
      mkLinea('l3', 'SKU-B', 10, 1),
    ];
    expect(allocateFifoIndexFixture(lineas, 'SKU-A')).toBe(3);
    expect(allocateFifoIndexFixture(lineas, 'SKU-B')).toBe(2);
    expect(allocateFifoIndexFixture(lineas, 'SKU-C')).toBe(1);
  });

  it('planFifoPromotion newStockQty=0 -> no-op', () => {
    const lineas = [mkLinea('l1', 'SKU-A', 5, 1)];
    const r = planFifoPromotion(lineas, 'SKU-A', 0);
    expect(r.absorbed.length).toBe(0);
    expect(r.consumedQty).toBe(0);
  });

  it('planFifoPromotion stock > BO -> absorbe todo y remaining > 0', () => {
    const lineas = [
      mkLinea('l1', 'SKU-A', 3, 1),
      mkLinea('l2', 'SKU-A', 2, 2),
    ];
    const r = planFifoPromotion(lineas, 'SKU-A', 10);
    expect(r.absorbed.length).toBe(2);
    expect(r.consumedQty).toBe(5);
    expect(r.remaining).toBe(5);
    // Resolved todos.
    expect(r.absorbed[0]!.resolved).toBe(true);
    expect(r.absorbed[1]!.resolved).toBe(true);
  });

  it('planFifoPromotion stock < BO -> split parcial en el ultimo FIFO', () => {
    const lineas = [
      mkLinea('l1', 'SKU-A', 3, 1),
      mkLinea('l2', 'SKU-A', 5, 2),
    ];
    const r = planFifoPromotion(lineas, 'SKU-A', 6);
    expect(r.absorbed.length).toBe(2);
    expect(r.consumedQty).toBe(6);
    expect(r.remaining).toBe(0);
    expect(r.absorbed[0]!.qty).toBe(3);
    expect(r.absorbed[0]!.resolved).toBe(true);
    expect(r.absorbed[1]!.qty).toBe(3); // parcial 3/5
    expect(r.absorbed[1]!.resolved).toBe(false);
  });

  it('planFifoPromotion respeta FIFO por fifo_index ASC (no por array order)', () => {
    const lineas = [
      mkLinea('l-late', 'SKU-A', 2, 5), // Agregado al array primero pero tiene fifo_index mas alto.
      mkLinea('l-early', 'SKU-A', 2, 1),
      mkLinea('l-mid', 'SKU-A', 2, 3),
    ];
    const r = planFifoPromotion(lineas, 'SKU-A', 6);
    expect(r.absorbed.length).toBe(3);
    expect(r.absorbed[0]!.lineaId).toBe('l-early');
    expect(r.absorbed[1]!.lineaId).toBe('l-mid');
    expect(r.absorbed[2]!.lineaId).toBe('l-late');
  });

  it('planFifoPromotion ignora lineas de otros SKUs', () => {
    const lineas = [
      mkLinea('l1', 'SKU-A', 3, 1),
      mkLinea('l2', 'SKU-B', 100, 1),
    ];
    const r = planFifoPromotion(lineas, 'SKU-A', 10);
    expect(r.absorbed.length).toBe(1);
    expect(r.absorbed[0]!.lineaId).toBe('l1');
  });

  it('planFifoPromotion ignora lineas cerradas (estado != backorder)', () => {
    const lineas = [
      mkLinea('l1', 'SKU-A', 3, 1, 'confirmed'),
      mkLinea('l2', 'SKU-A', 2, 2, 'backorder'),
    ];
    const r = planFifoPromotion(lineas, 'SKU-A', 10);
    expect(r.absorbed.length).toBe(1);
    expect(r.absorbed[0]!.lineaId).toBe('l2');
  });

  it('planFifoPromotion ignora lineas sin fifo_index (nunca fueron BO)', () => {
    const lineas = [
      mkLinea('l1', 'SKU-A', 3, null),
      mkLinea('l2', 'SKU-A', 2, 1),
    ];
    const r = planFifoPromotion(lineas, 'SKU-A', 10);
    expect(r.absorbed.length).toBe(1);
    expect(r.absorbed[0]!.lineaId).toBe('l2');
  });

  it('FifoLock: 2 runs concurrentes sobre el mismo lock -> 2do rechaza', async () => {
    const lock = new FifoLock();
    let completedA = false;
    const pA = lock.run(async () => {
      await new Promise((r) => setTimeout(r, 20));
      completedA = true;
      return 'A';
    });
    // Mientras A corre, intentamos B — debe tirar.
    await expect(lock.run(async () => 'B')).rejects.toThrow('fifo_concurrent_write_rejected');
    await pA;
    expect(completedA).toBe(true);
    // Despues del completa A, B si puede correr.
    const resB = await lock.run(async () => 'B');
    expect(resB).toBe('B');
  });
});
