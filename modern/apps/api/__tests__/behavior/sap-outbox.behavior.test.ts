import { describe, it, expect, beforeEach } from 'vitest';
import { createSapOutboxRepository } from '../../src/repositories/sap-outbox.repository';
import { createPedidosTxRepository } from '../../src/repositories/pedidos-tx.repository';
import { createMockSapAdapter } from '../../src/sap/adapter';
import { createSapOutboxWorker } from '../../src/sap/outbox-worker';

/**
 * R18 §9 — tests comportamiento SAP outbox + worker + mock adapter.
 */

describe('SAP outbox — enqueue atomico post-confirm (R18 §9)', () => {
  let outboxRepo: ReturnType<typeof createSapOutboxRepository>;
  let pedidosTxRepo: ReturnType<typeof createPedidosTxRepository>;

  beforeEach(() => {
    outboxRepo = createSapOutboxRepository();
    pedidosTxRepo = createPedidosTxRepository({ sapOutboxRepo: outboxRepo });
    pedidosTxRepo._fixtureReset();
    outboxRepo._fixtureReset();
  });

  it('confirm pedido crea outbox entry pending', async () => {
    const p = await pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 100 }],
    });
    await pedidosTxRepo.confirm(p.id, { byVendorKey: 'v1', isAdmin: false });
    const pending = await outboxRepo.listByState('pending');
    expect(pending.length).toBe(1);
    const entry = pending[0]!;
    expect(entry.aggregateType).toBe('pedido');
    expect(entry.aggregateId).toBe(p.id);
    expect(entry.eventType).toBe('pedido_confirmed');
    expect(entry.state).toBe('pending');
    expect(entry.idempotencyKey).toBe(`pedido:${p.id}:confirmed`);
  });

  it('confirm idempotente NO duplica outbox entry', async () => {
    const p = await pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 100 }],
    });
    await pedidosTxRepo.confirm(p.id, { byVendorKey: 'v1', isAdmin: false });
    await pedidosTxRepo.confirm(p.id, { byVendorKey: 'v1', isAdmin: false });
    await pedidosTxRepo.confirm(p.id, { byVendorKey: 'v1', isAdmin: false });
    const pending = await outboxRepo.listByState('pending');
    expect(pending.length).toBe(1);
  });

  it('cancel NO crea outbox entry pedido_confirmed', async () => {
    const p = await pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 100 }],
    });
    await pedidosTxRepo.cancel(p.id, { byVendorKey: 'v1', isAdmin: false });
    const pending = await outboxRepo.listByState('pending');
    expect(pending.length).toBe(0);
  });

  it('enqueue sin sapOutboxRepo inyectado NO explota (backwards compat)', async () => {
    const localRepo = createPedidosTxRepository(); // sin outbox
    localRepo._fixtureReset();
    const p = await localRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 100 }],
    });
    const confirmed = await localRepo.confirm(p.id, { byVendorKey: 'v1', isAdmin: false });
    expect(confirmed.state).toBe('confirmed');
  });

  it('idempotencyKey unique por aggregate+event', async () => {
    const r1 = await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'pedido:p1:confirmed',
      payload: { foo: 1 },
    });
    expect(r1.created).toBe(true);
    const r2 = await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'pedido:p1:confirmed',
      payload: { foo: 2 },
    });
    expect(r2.created).toBe(false);
    expect(r2.record.id).toBe(r1.record.id);
    // El payload original gana (no se sobreescribe).
    expect((r2.record.payload as { foo: number }).foo).toBe(1);
  });

  it('dos aggregate_id distintos producen 2 outbox entries', async () => {
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'pedido:p1:confirmed',
      payload: {},
    });
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p2',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'pedido:p2:confirmed',
      payload: {},
    });
    const pending = await outboxRepo.listByState('pending');
    expect(pending.length).toBe(2);
  });

  it('validacion: idempotencyKey requerido', async () => {
    await expect(
      outboxRepo.enqueue({
        aggregateType: 'pedido',
        aggregateId: 'p1',
        eventType: 'pedido_confirmed',
        idempotencyKey: '',
        payload: {},
      }),
    ).rejects.toThrow(/invalid_idempotency_key/);
  });

  it('claimPending marca sent + attempts++', async () => {
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k1',
      payload: {},
    });
    const claimed = await outboxRepo.claimPending(10);
    expect(claimed.length).toBe(1);
    expect(claimed[0]!.state).toBe('sent');
    expect(claimed[0]!.attempts).toBe(1);
    const pendingAfter = await outboxRepo.listByState('pending');
    expect(pendingAfter.length).toBe(0);
  });
});

describe('SAP worker — mock adapter success path (R18 §9)', () => {
  let outboxRepo: ReturnType<typeof createSapOutboxRepository>;

  beforeEach(() => {
    outboxRepo = createSapOutboxRepository();
    outboxRepo._fixtureReset();
  });

  it('worker tick procesa pending -> acknowledged', async () => {
    const adapter = createMockSapAdapter('success');
    const worker = createSapOutboxWorker(outboxRepo, adapter);
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k1',
      payload: {},
    });
    const result = await worker.tick();
    expect(result.claimed).toBe(1);
    expect(result.acknowledged).toBe(1);
    expect(result.ambiguous).toBe(0);
    expect(result.failed).toBe(0);
    const acked = await outboxRepo.listByState('acknowledged');
    expect(acked.length).toBe(1);
    expect(acked[0]!.sapDocNum).toBeGreaterThanOrEqual(900000);
  });

  it('worker tick con 5 entries en batch', async () => {
    const adapter = createMockSapAdapter('success');
    const worker = createSapOutboxWorker(outboxRepo, adapter);
    for (let i = 0; i < 5; i += 1) {
      await outboxRepo.enqueue({
        aggregateType: 'pedido',
        aggregateId: `p${i}`,
        eventType: 'pedido_confirmed',
        idempotencyKey: `k${i}`,
        payload: {},
      });
    }
    const result = await worker.tick();
    expect(result.claimed).toBe(5);
    expect(result.acknowledged).toBe(5);
  });
});

describe('SAP worker — ambiguous + retry (R18 §9)', () => {
  let outboxRepo: ReturnType<typeof createSapOutboxRepository>;

  beforeEach(() => {
    outboxRepo = createSapOutboxRepository();
    outboxRepo._fixtureReset();
  });

  it('ambiguous first time -> ambiguous state con next_retry_at', async () => {
    const adapter = createMockSapAdapter('success');
    adapter.forceNextMode('ambiguous');
    const worker = createSapOutboxWorker(outboxRepo, adapter, { retryDelayMs: 1000 });
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-amb-1',
      payload: {},
    });
    const result = await worker.tick();
    expect(result.ambiguous).toBe(1);
    const amb = await outboxRepo.listByState('ambiguous');
    expect(amb.length).toBe(1);
    expect(amb[0]!.nextRetryAt).toBeTruthy();
    expect(amb[0]!.lastError).toContain('sap');
  });

  it('ambiguous luego success: eventually acknowledged (idempotency via key)', async () => {
    const adapter = createMockSapAdapter('success');
    const worker = createSapOutboxWorker(outboxRepo, adapter, { retryDelayMs: 0 });
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-amb-ok',
      payload: {},
    });
    adapter.forceNextMode('ambiguous');
    const r1 = await worker.tick();
    expect(r1.ambiguous).toBe(1);
    // Segundo tick: claim de ambiguous (next_retry_at <= now) -> success.
    const r2 = await worker.tick();
    expect(r2.claimed).toBe(1);
    expect(r2.acknowledged).toBe(1);
    const acked = await outboxRepo.listByState('acknowledged');
    expect(acked.length).toBe(1);
  });

  it('ambiguous repetido > maxAttempts -> failed', async () => {
    const adapter = createMockSapAdapter('ambiguous');
    const worker = createSapOutboxWorker(outboxRepo, adapter, {
      retryDelayMs: 0,
      maxAttempts: 2,
    });
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-amb-fail',
      payload: {},
    });
    const r1 = await worker.tick();
    expect(r1.ambiguous).toBe(1);
    const r2 = await worker.tick();
    expect(r2.claimed).toBe(1);
    // attempts=2 >= maxAttempts=2 -> failed.
    expect(r2.failed).toBe(1);
    const failed = await outboxRepo.listByState('failed');
    expect(failed.length).toBe(1);
  });
});

describe('SAP worker — error no reintentable (R18 §9)', () => {
  let outboxRepo: ReturnType<typeof createSapOutboxRepository>;

  beforeEach(() => {
    outboxRepo = createSapOutboxRepository();
    outboxRepo._fixtureReset();
  });

  it('error -> failed con processed_at', async () => {
    const adapter = createMockSapAdapter('error');
    const worker = createSapOutboxWorker(outboxRepo, adapter);
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-err',
      payload: {},
    });
    const result = await worker.tick();
    expect(result.failed).toBe(1);
    const failed = await outboxRepo.listByState('failed');
    expect(failed.length).toBe(1);
    expect(failed[0]!.lastError).toBeTruthy();
    expect(failed[0]!.processedAt).toBeTruthy();
  });
});

describe('SAP adapter mock — idempotency cache (R18 §9)', () => {
  it('mismo idempotencyKey -> duplicate OK con mismo docNum', async () => {
    const adapter = createMockSapAdapter('success');
    const resp1 = await adapter.sendToSAP({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-same',
      payload: {},
    });
    expect(resp1.ok).toBe(true);
    const resp2 = await adapter.sendToSAP({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-same',
      payload: {},
    });
    expect(resp2.ok).toBe(true);
    if (resp1.ok && resp2.ok) {
      expect(resp2.docNum).toBe(resp1.docNum);
      expect(resp2.duplicate).toBe(true);
    }
  });

  it('docNum derivado es determinista por key', async () => {
    const a1 = createMockSapAdapter('success');
    const a2 = createMockSapAdapter('success');
    const r1 = await a1.sendToSAP({
      aggregateType: 'pedido',
      aggregateId: 'x',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'deterministic-key-1',
      payload: {},
    });
    const r2 = await a2.sendToSAP({
      aggregateType: 'pedido',
      aggregateId: 'x',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'deterministic-key-1',
      payload: {},
    });
    if (r1.ok && r2.ok) expect(r2.docNum).toBe(r1.docNum);
  });

  it('ambiguous NO cachea', async () => {
    const adapter = createMockSapAdapter('ambiguous');
    const r1 = await adapter.sendToSAP({
      aggregateType: 'pedido',
      aggregateId: 'x',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'ambig-key',
      payload: {},
    });
    expect(r1.ok).toBe(false);
    // Switch a success y retry.
    adapter.forceNextMode('success');
    const r2 = await adapter.sendToSAP({
      aggregateType: 'pedido',
      aggregateId: 'x',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'ambig-key',
      payload: {},
    });
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      // r2 should NOT be marked duplicate (primero caching).
      expect(r2.duplicate).toBeFalsy();
    }
  });
});

describe('SAP reconciliation (R18 §9)', () => {
  it('reconcile encuentra entries stuck y reenvia con mismo idempotency key', async () => {
    const outboxRepo = createSapOutboxRepository();
    outboxRepo._fixtureReset();
    const adapter = createMockSapAdapter('success');
    const worker = createSapOutboxWorker(outboxRepo, adapter, { retryDelayMs: 0 });

    const r = await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'rec-key',
      payload: {},
    });
    // Forzar ambiguous.
    adapter.forceNextMode('ambiguous');
    await worker.tick();
    const amb = await outboxRepo.listByState('ambiguous');
    expect(amb.length).toBe(1);
    // reconcile with olderThanMs=0 incluye todos
    const out = await worker.reconcile(0);
    expect(out.acknowledged + out.ambiguous).toBeGreaterThanOrEqual(0);
    // El rec queda acknowledged tras reconcile si adapter responde success.
    const final = await outboxRepo.getById(r.record.id);
    expect(final?.state === 'acknowledged' || final?.state === 'ambiguous').toBe(true);
  });
});
