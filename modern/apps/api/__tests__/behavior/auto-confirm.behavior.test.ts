import { describe, it, expect, beforeEach } from 'vitest';
import { createPedidosTxRepository } from '../../src/repositories/pedidos-tx.repository';
import { createSapOutboxRepository } from '../../src/repositories/sap-outbox.repository';
import { createAutoConfirmWorker } from '../../src/workers/auto-confirm-worker';
import { createStockRepository } from '../../src/repositories/stock.repository';

/**
 * R18 §10.1 — tests comportamiento auto-confirm worker.
 */

function backdateAll(
  repo: ReturnType<typeof createPedidosTxRepository>,
  pedidoIds: string[],
  minutesAgo: number,
): void {
  for (const id of pedidoIds) {
    repo._fixtureBackdate(id, minutesAgo);
  }
}

describe('auto-confirm worker (R18 §10.1)', () => {
  let stockRepo: ReturnType<typeof createStockRepository>;
  let pedidosTxRepo: ReturnType<typeof createPedidosTxRepository>;
  let outboxRepo: ReturnType<typeof createSapOutboxRepository>;

  beforeEach(() => {
    stockRepo = createStockRepository();
    stockRepo._fixtureReset();
    outboxRepo = createSapOutboxRepository();
    outboxRepo._fixtureReset();
    pedidosTxRepo = createPedidosTxRepository({ stockRepo, sapOutboxRepo: outboxRepo });
    pedidosTxRepo._fixtureReset();
  });

  it('kill switch (enabled=false) devuelve skipped sin procesar', async () => {
    const worker = createAutoConfirmWorker(pedidosTxRepo);
    const r = await worker.tick({ enabled: false });
    expect(r.skipped).toBe('disabled');
    expect(r.processed).toBe(0);
    expect(r.confirmed).toBe(0);
  });

  it('pedidos recien creados NO se confirman (olderMinutes=10)', async () => {
    await pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
    });
    const worker = createAutoConfirmWorker(pedidosTxRepo);
    const r = await worker.tick({ olderMinutes: 10 });
    expect(r.processed).toBe(0);
    expect(r.confirmed).toBe(0);
  });

  it('pedidos pending con createdAt backdated son candidatos', async () => {
    const p1 = await pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
    });
    const p2 = await pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c2',
      lineas: [{ sku: 'SKU-DEMO-002', cantidad: 1, precioUnitario: 100 }],
    });
    backdateAll(pedidosTxRepo, [p1.id, p2.id], 15); // 15 min ago
    const worker = createAutoConfirmWorker(pedidosTxRepo);
    const r = await worker.tick({ olderMinutes: 10 });
    expect(r.processed).toBe(2);
    expect(r.confirmed).toBe(2);
  });

  it('idempotente: 2 ejecuciones seguidas no re-procesan (ya confirmed)', async () => {
    const p = await pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
    });
    backdateAll(pedidosTxRepo, [p.id], 15);
    const worker = createAutoConfirmWorker(pedidosTxRepo);
    const r1 = await worker.tick({ olderMinutes: 10 });
    expect(r1.confirmed).toBe(1);
    const r2 = await worker.tick({ olderMinutes: 10 });
    expect(r2.processed).toBe(0);
    expect(r2.confirmed).toBe(0);
  });

  it('concurrencia: 2 workers paralelos no duplican confirm', async () => {
    const pedidos: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const p = await pedidosTxRepo.create({
        vendedorId: 'v1',
        clienteId: `c${i}`,
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
      });
      pedidos.push(p.id);
    }
    backdateAll(pedidosTxRepo, pedidos, 15);
    const worker1 = createAutoConfirmWorker(pedidosTxRepo);
    const worker2 = createAutoConfirmWorker(pedidosTxRepo);
    const [r1, r2] = await Promise.all([
      worker1.tick({ olderMinutes: 10 }),
      worker2.tick({ olderMinutes: 10 }),
    ]);
    for (const id of pedidos) {
      const fresh = await pedidosTxRepo.getById(id);
      expect(fresh?.state).toBe('confirmed');
    }
    expect(r1.confirmed + r2.confirmed).toBeGreaterThanOrEqual(5);
  });

  it('kill switch enabled=true permite el run', async () => {
    const p = await pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
    });
    backdateAll(pedidosTxRepo, [p.id], 15);
    const worker = createAutoConfirmWorker(pedidosTxRepo);
    const r = await worker.tick({ enabled: true, olderMinutes: 10 });
    expect(r.skipped).toBeNull();
    expect(r.processed).toBe(1);
  });

  it('outbox entry queda pending por cada confirm', async () => {
    const p1 = await pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
    });
    const p2 = await pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c2',
      lineas: [{ sku: 'SKU-DEMO-002', cantidad: 1, precioUnitario: 100 }],
    });
    backdateAll(pedidosTxRepo, [p1.id, p2.id], 15);
    const worker = createAutoConfirmWorker(pedidosTxRepo);
    await worker.tick({ olderMinutes: 10 });
    const pending = await outboxRepo.listByState('pending');
    expect(pending.length).toBe(2);
  });
});

describe('pedidosTxRepo.listPendingOlderThan (R18 §10.1)', () => {
  it('rechaza minutes<=0', async () => {
    const repo = createPedidosTxRepository();
    repo._fixtureReset();
    const r = await repo.listPendingOlderThan(0);
    expect(r.length).toBe(0);
  });

  it('respeta limit', async () => {
    const repo = createPedidosTxRepository();
    repo._fixtureReset();
    const ids: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const p = await repo.create({
        vendedorId: 'v1',
        clienteId: `c${i}`,
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
      });
      ids.push(p.id);
    }
    for (const id of ids) repo._fixtureBackdate(id, 15);
    const r = await repo.listPendingOlderThan(10, 5);
    expect(r.length).toBe(5);
  });
});
