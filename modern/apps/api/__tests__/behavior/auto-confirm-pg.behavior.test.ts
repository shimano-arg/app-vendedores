import { describe, it, expect, beforeEach } from 'vitest';
import { createPedidosTxRepository } from '../../src/repositories/pedidos-tx.repository';
import { createSapOutboxRepository } from '../../src/repositories/sap-outbox.repository';
import { createStockRepository } from '../../src/repositories/stock.repository';
import { createAutoConfirmPgWorker } from '../../src/workers/auto-confirm-pg-worker';

/**
 * R19 Frente B §8.e — Auto-confirm worker con pg_try_advisory_lock.
 *
 * El test fixture-mode valida la lógica del tick sin lock (useAdvisoryLock=false);
 * el test PG se agrega en la suite sap-outbox-real al share db setup.
 */

describe('auto-confirm-pg worker (R19 §8.e, fixture)', () => {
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

  it('kill switch (enabled=false) devuelve skipped', async () => {
    const worker = createAutoConfirmPgWorker({ pedidosTxRepo });
    const r = await worker.tick({ enabled: false });
    expect(r.skipped).toBe('disabled');
    expect(r.processed).toBe(0);
    expect(r.lockAcquired).toBe(false);
  });

  it('sin db (fixture mode): tick corre sin lock y procesa', async () => {
    const p = await pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
    });
    pedidosTxRepo._fixtureBackdate(p.id, 15);
    const worker = createAutoConfirmPgWorker({ pedidosTxRepo });
    const r = await worker.tick({ useAdvisoryLock: false, olderMinutes: 10 });
    expect(r.skipped).toBeNull();
    expect(r.processed).toBeGreaterThanOrEqual(1);
    expect(r.confirmed).toBeGreaterThanOrEqual(1);
  });

  it('respeta umbral olderMinutes (10 por default)', async () => {
    const p = await pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
    });
    // Pedido reciente (no backdate) -> NO debe confirmar con olderMinutes=10.
    const worker = createAutoConfirmPgWorker({ pedidosTxRepo });
    const r = await worker.tick({ useAdvisoryLock: false, olderMinutes: 10 });
    expect(r.confirmed).toBe(0);
    // Verificamos que no se haya tocado p.
    const after = await pedidosTxRepo.getById(p.id);
    expect(after?.state).toBe('pending');
  });

  it('lockKeyName expuesto para audit', () => {
    const worker = createAutoConfirmPgWorker({ pedidosTxRepo });
    expect(worker.lockKeyName).toBe('modern:auto-confirm');
  });
});
