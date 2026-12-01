import { describe, it, expect, beforeEach } from 'vitest';
import { createBackorderRepository } from '../../src/repositories/backorder.repository';
import { createStockRepository } from '../../src/repositories/stock.repository';
import { createBoAsigFifoWorker } from '../../src/workers/bo-asig-fifo-worker';

/**
 * R18 §10.3 — FIFO virtual BO -> ASIG. Tests comportamiento.
 */

describe('promoteBackordersFIFO (R18 §10.3)', () => {
  let backorderRepo: ReturnType<typeof createBackorderRepository>;

  beforeEach(() => {
    backorderRepo = createBackorderRepository();
    backorderRepo._fixtureReset();
  });

  function addBo(id: string, pedidoId: string, sku: string, qty: number, createdAt: string): void {
    backorderRepo._fixtureAdd({
      id,
      pedidoId,
      pedidoLineaId: `${id}-line`,
      sku,
      qtyPendiente: qty,
      qtyCumplida: 0,
      createdAt,
      resolvedAt: null,
    });
  }

  it('newStockQty<=0 no absorbe nada', async () => {
    addBo('bo1', 'p1', 'SKU-X', 10, '2026-01-01T00:00:00Z');
    const r = await backorderRepo.promoteBackordersFIFO('SKU-X', 0);
    expect(r.absorbed.length).toBe(0);
    expect(r.remaining).toBe(0);
  });

  it('stock >= total BO: absorbe todos y resuelve', async () => {
    addBo('bo1', 'p1', 'SKU-X', 5, '2026-01-01T00:00:00Z');
    addBo('bo2', 'p2', 'SKU-X', 3, '2026-01-01T00:01:00Z');
    const r = await backorderRepo.promoteBackordersFIFO('SKU-X', 10);
    expect(r.absorbed.length).toBe(2);
    expect(r.absorbed[0]!.resolved).toBe(true);
    expect(r.absorbed[1]!.resolved).toBe(true);
    expect(r.remaining).toBe(2);
  });

  it('stock parcial: absorbe en orden FIFO (created_at ASC)', async () => {
    addBo('bo1', 'p1', 'SKU-X', 5, '2026-01-01T00:00:00Z');
    addBo('bo2', 'p2', 'SKU-X', 5, '2026-01-01T00:01:00Z');
    addBo('bo3', 'p3', 'SKU-X', 5, '2026-01-01T00:02:00Z');
    const r = await backorderRepo.promoteBackordersFIFO('SKU-X', 7);
    // bo1: 5 full. bo2: 2 parcial. bo3: no tocado.
    expect(r.absorbed.length).toBe(2);
    expect(r.absorbed[0]!.id).toBe('bo1');
    expect(r.absorbed[0]!.qty).toBe(5);
    expect(r.absorbed[0]!.resolved).toBe(true);
    expect(r.absorbed[1]!.id).toBe('bo2');
    expect(r.absorbed[1]!.qty).toBe(2);
    expect(r.absorbed[1]!.resolved).toBe(false);
    expect(r.remaining).toBe(0);
  });

  it('filtra por sku correctamente', async () => {
    addBo('bo-a', 'p1', 'SKU-A', 10, '2026-01-01T00:00:00Z');
    addBo('bo-b', 'p2', 'SKU-B', 10, '2026-01-01T00:01:00Z');
    const r = await backorderRepo.promoteBackordersFIFO('SKU-A', 5);
    expect(r.absorbed.length).toBe(1);
    expect(r.absorbed[0]!.id).toBe('bo-a');
  });

  it('BO ya resueltos no se re-tocan', async () => {
    addBo('bo1', 'p1', 'SKU-X', 10, '2026-01-01T00:00:00Z');
    await backorderRepo.promoteBackordersFIFO('SKU-X', 10);
    const r2 = await backorderRepo.promoteBackordersFIFO('SKU-X', 5);
    expect(r2.absorbed.length).toBe(0);
  });

  it('absorcion parcial puede continuar en un segundo tick', async () => {
    addBo('bo1', 'p1', 'SKU-X', 10, '2026-01-01T00:00:00Z');
    const r1 = await backorderRepo.promoteBackordersFIFO('SKU-X', 3);
    expect(r1.absorbed[0]!.qty).toBe(3);
    expect(r1.absorbed[0]!.resolved).toBe(false);
    const r2 = await backorderRepo.promoteBackordersFIFO('SKU-X', 10);
    expect(r2.absorbed[0]!.qty).toBe(7);
    expect(r2.absorbed[0]!.resolved).toBe(true);
    expect(r2.remaining).toBe(3);
  });

  it('worker tick wrapper funciona end-to-end', async () => {
    addBo('bo1', 'p1', 'SKU-X', 5, '2026-01-01T00:00:00Z');
    const stockRepo = createStockRepository();
    stockRepo._fixtureReset();
    const worker = createBoAsigFifoWorker(backorderRepo, stockRepo);
    const r = await worker.tick({ sku: 'SKU-X', newStockQty: 10 });
    expect(r.sku).toBe('SKU-X');
    expect(r.absorbedCount).toBe(1);
    expect(r.fullyResolved).toBe(1);
    expect(r.remaining).toBe(5);
  });

  it('worker falla sin sku', async () => {
    const stockRepo = createStockRepository();
    stockRepo._fixtureReset();
    const worker = createBoAsigFifoWorker(backorderRepo, stockRepo);
    await expect(worker.tick({ sku: '', newStockQty: 10 })).rejects.toThrow(/sku_required/);
  });
});
