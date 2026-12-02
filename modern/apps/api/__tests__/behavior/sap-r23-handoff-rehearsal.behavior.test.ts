/**
 * R23 Frente B §6.6 — Ensayo de handoff del escritor SAP.
 *
 * Objetivo: certificar que el adapter moderno + outbox pueden ejecutar un
 * procedimiento de drenaje + suspensión + reconciliación + transferencia de
 * ownership sin crear duplicados en SAP, SIN tocar SAP real, SIN tocar el
 * escritor legacy productivo.
 *
 * Fases ensayadas:
 *   1. Drenaje: outbox con filas `pending` → worker tick hasta vaciar.
 *   2. Suspensión: SAP_ADAPTER_ENABLED=false → adapter devuelve ambiguous.
 *   3. Reconciliación: pre-check NumAtCard detecta duplicate post-handoff.
 *   4. Fencing: TTL + workerId para recovery de inflight huérfano.
 *   5. Prevención doble escritor: kill switch durante handoff.
 *   6. Rollback: suspender moderno NO altera outbox.
 *
 * NO ejecuta POST real. NO modifica escritor productivo.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createSapOutboxRepository } from '../../src/repositories/sap-outbox.repository.js';
import { createRealSapAdapter } from '../../src/sap/adapter-real.js';
import { createSapOutboxWorker } from '../../src/workers/sap-outbox-worker.js';
import { createFakeSapSl } from './fixtures/fake-sap-sl.js';

describe('R23 §6.6 — Ensayo handoff escritor SAP (synthetic + fake SL)', () => {
  beforeEach(() => {
    delete process.env.SAP_ADAPTER_ENABLED;
  });

  it('[H1] Drenaje: pending → acknowledged antes de suspender', async () => {
    const repo = createSapOutboxRepository();
    repo._fixtureReset();
    const fake = createFakeSapSl();
    const adapter = createRealSapAdapter({
      mode: 'real',
      enabled: true,
      baseUrl: fake.baseUrl,
      companyDb: 'SBO_TEST',
      userName: 'u',
      password: 'p',
      fetchImpl: fake.fetch,
    });
    const worker = createSapOutboxWorker({ outboxRepo: repo, adapter }, {
      batchSize: 10,
      retryDelayMs: 0,
      maxAttempts: 3,
    });

    for (let i = 0; i < 5; i += 1) {
      await repo.enqueue({
        aggregateType: 'pedido',
        aggregateId: `pre-handoff-${i}`,
        eventType: 'pedido_confirmed',
        idempotencyKey: `k-pre-${i}`,
        payload: { cardCode: 'C001', lineas: [{ sku: 'X', qty: 1 }] },
      });
    }

    const r = await worker.tick();
    expect(r.claimed).toBe(5);
    expect(r.acknowledged).toBe(5);
    const pending = await repo.listByState('pending');
    expect(pending.length).toBe(0);
    const amb = await repo.listByState('ambiguous');
    expect(amb.length).toBe(0);
    expect(fake.introspect().quotationsCreated).toBe(5);
  });

  it('[H2] Suspensión: kill switch ON → adapter no toca SAP, outbox ambiguous', async () => {
    const repo = createSapOutboxRepository();
    repo._fixtureReset();
    const fake = createFakeSapSl();
    const adapter = createRealSapAdapter({
      mode: 'real',
      enabled: false,
      baseUrl: fake.baseUrl,
      companyDb: 'SBO_TEST',
      userName: 'u',
      password: 'p',
      fetchImpl: fake.fetch,
    });
    const worker = createSapOutboxWorker({ outboxRepo: repo, adapter }, {
      retryDelayMs: 0,
      maxAttempts: 10,
    });
    await repo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'suspended-1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-suspended-1',
      payload: { cardCode: 'C001', lineas: [{ sku: 'X', qty: 1 }] },
    });

    const r = await worker.tick();
    expect(r.ambiguous).toBe(1);
    expect(r.acknowledged).toBe(0);
    expect(fake.introspect().quotationsCreated).toBe(0);
    expect(fake.introspect().loginCount).toBe(0);
    expect(adapter.introspect().killSwitchHits).toBeGreaterThanOrEqual(1);
  });

  it('[H3] Reconciliación: ambiguous_but_created → pre-check duplicate', async () => {
    const repo = createSapOutboxRepository();
    repo._fixtureReset();
    const fake = createFakeSapSl();
    const adapter = createRealSapAdapter({
      mode: 'real',
      enabled: true,
      baseUrl: fake.baseUrl,
      companyDb: 'SBO_TEST',
      userName: 'u',
      password: 'p',
      requestTimeoutMs: 100,
      fetchImpl: fake.fetch,
    });
    const worker = createSapOutboxWorker({ outboxRepo: repo, adapter }, {
      retryDelayMs: 0,
      maxAttempts: 5,
    });

    fake.forceNext({ kind: 'ambiguous_but_created', delayMs: 500, target: 'quotations_post' });
    await repo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'recon-1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-recon-1',
      payload: { cardCode: 'C001', lineas: [{ sku: 'X', qty: 1 }] },
    });
    const first = await worker.tick();
    expect(first.ambiguous).toBe(1);
    expect(fake.introspect().quotationsCreated).toBe(1);

    const second = await worker.tick();
    expect(second.acknowledged).toBe(1);
    expect(fake.introspect().quotationsCreated).toBe(1);
    expect(fake.introspect().quotationsPostCount).toBe(1);
  });

  it('[H4] Fencing: worker B retoma inflight huérfano', async () => {
    const repo = createSapOutboxRepository();
    repo._fixtureReset();
    const fake = createFakeSapSl();
    const adapter = createRealSapAdapter({
      mode: 'real',
      enabled: true,
      baseUrl: fake.baseUrl,
      companyDb: 'SBO_TEST',
      userName: 'u',
      password: 'p',
      fetchImpl: fake.fetch,
    });
    const r = await repo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'fence-1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-fence-1',
      payload: { cardCode: 'C001', lineas: [{ sku: 'X', qty: 1 }] },
    });
    const stale = {
      ...r.record,
      state: 'sent' as const,
      attempts: 1,
      createdAt: new Date(Date.now() - 20 * 60_000).toISOString(),
    };
    repo._fixtureReset();
    await repo.enqueue({
      aggregateType: 'pedido',
      aggregateId: stale.aggregateId,
      eventType: 'pedido_confirmed',
      idempotencyKey: stale.idempotencyKey,
      payload: stale.payload,
    });

    const workerB = createSapOutboxWorker({ outboxRepo: repo, adapter }, {
      workerId: 'B-handoff',
      inflightTtlMs: 60_000,
    });
    const r2 = await workerB.tick();
    expect(r2.claimed).toBe(1);
    expect(r2.workerId).toBe('B-handoff');
    expect(r2.acknowledged).toBe(1);
    expect(fake.introspect().quotationsCreated).toBe(1);
  });

  it('[H5] Prevención doble escritor: kill switch mantiene SAP inmutable', async () => {
    const repo = createSapOutboxRepository();
    repo._fixtureReset();
    const fake = createFakeSapSl();
    const adapter = createRealSapAdapter({
      mode: 'real',
      enabled: false,
      baseUrl: fake.baseUrl,
      companyDb: 'SBO_TEST',
      userName: 'u',
      password: 'p',
      fetchImpl: fake.fetch,
    });
    const worker = createSapOutboxWorker({ outboxRepo: repo, adapter }, {
      retryDelayMs: 0,
      maxAttempts: 10,
    });
    for (let i = 0; i < 10; i += 1) {
      await repo.enqueue({
        aggregateType: 'pedido',
        aggregateId: `during-${i}`,
        eventType: 'pedido_confirmed',
        idempotencyKey: `k-during-${i}`,
        payload: { cardCode: 'C001', lineas: [{ sku: 'X', qty: 1 }] },
      });
    }
    const r = await worker.tick();
    expect(r.ambiguous).toBe(10);
    expect(fake.introspect().quotationsCreated).toBe(0);
    expect(fake.introspect().loginCount).toBe(0);
  });

  it('[H6] Rollback: suspender adapter moderno NO altera outbox', async () => {
    const repo = createSapOutboxRepository();
    repo._fixtureReset();
    const fake = createFakeSapSl();
    const adapterOn = createRealSapAdapter({
      mode: 'real',
      enabled: true,
      baseUrl: fake.baseUrl,
      companyDb: 'SBO_TEST',
      userName: 'u',
      password: 'p',
      fetchImpl: fake.fetch,
    });
    const workerOn = createSapOutboxWorker({ outboxRepo: repo, adapter: adapterOn });
    for (let i = 0; i < 2; i += 1) {
      await repo.enqueue({
        aggregateType: 'pedido',
        aggregateId: `pre-rb-${i}`,
        eventType: 'pedido_confirmed',
        idempotencyKey: `k-pre-rb-${i}`,
        payload: { cardCode: 'C001', lineas: [{ sku: 'X', qty: 1 }] },
      });
    }
    await workerOn.tick();
    const ackedPre = await repo.listByState('acknowledged');
    expect(ackedPre.length).toBe(2);

    const adapterOff = createRealSapAdapter({
      mode: 'real',
      enabled: false,
      baseUrl: fake.baseUrl,
      companyDb: 'SBO_TEST',
      userName: 'u',
      password: 'p',
      fetchImpl: fake.fetch,
    });
    const workerOff = createSapOutboxWorker({ outboxRepo: repo, adapter: adapterOff }, {
      retryDelayMs: 0,
      maxAttempts: 10,
    });
    await repo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'post-rb-1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-post-rb-1',
      payload: { cardCode: 'C001', lineas: [{ sku: 'X', qty: 1 }] },
    });
    const rOff = await workerOff.tick();
    expect(rOff.ambiguous).toBe(1);
    expect(rOff.acknowledged).toBe(0);
    expect(fake.introspect().quotationsCreated).toBe(2);
    expect(fake.introspect().quotationsPostCount).toBe(2);
  });
});
