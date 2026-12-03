import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createSqCancelCandidatesRepository } from '../../src/repositories/sq-cancel-candidates.repository';
import { createSapOutboxRepository } from '../../src/repositories/sap-outbox.repository';
import { createSqCancelWorker } from '../../src/workers/sq-cancel-worker';

/**
 * R24 P11.B — tests behavior del worker de cancelacion automatica de SQs
 * expiradas. Preserva contrato legacy sqCancelExpiredCF:
 *
 *   - TTL = 15 dias desde `confirmed_at` (estricto >).
 *   - Solo pedidos state='confirmed' con doc_num + lineas confirmed + qty_open>0.
 *   - Excluir pedidos con factura asociada (defense-in-depth).
 *   - Shadow mode default cuando SAP_ADAPTER_ENABLED != 'true'.
 *   - kill switch enabled=false devuelve skipped sin trabajar.
 *   - Idempotencia por bucket diario + UNIQUE del outbox.
 *
 * NO POST real a SAP: el worker solo encola en sap_outbox (mock/fixture).
 */

const T0 = new Date('2026-12-02T10:00:00.000Z');
const daysAgo = (n: number): string =>
  new Date(T0.getTime() - n * 24 * 60 * 60 * 1000).toISOString();

function seedPedido(
  candidatesRepo: ReturnType<typeof createSqCancelCandidatesRepository>,
  overrides: Partial<{
    pedidoId: string;
    vendedorId: string;
    clienteId: string;
    state: string;
    docNum: number | null;
    confirmedAt: string | null;
    closed: boolean;
    hasFactura: boolean;
    lines: Array<{
      lineId: string;
      sku: string;
      cantidad: number;
      qtyOpen: number;
      precioUnitario: number;
      estado: string;
    }>;
  }> = {},
): string {
  const pedidoId = overrides.pedidoId ?? `ped-${Math.random().toString(36).slice(2, 8)}`;
  // `docNum` acepta `null` explicito como "no viajo a SAP". Usamos `in` para
  // distinguir `undefined` (no seteado) vs `null` (explicitamente nulo).
  const docNum = 'docNum' in overrides ? (overrides.docNum as number | null) : 500123;
  candidatesRepo._fixtureSeed({
    pedidoId,
    vendedorId: overrides.vendedorId ?? 'v1',
    clienteId: overrides.clienteId ?? 'c1',
    state: overrides.state ?? 'confirmed',
    docNum,
    confirmedAt: overrides.confirmedAt ?? daysAgo(20),
    closed: overrides.closed ?? false,
    hasFactura: overrides.hasFactura ?? false,
    lines: overrides.lines ?? [
      {
        lineId: `${pedidoId}-L1`,
        sku: 'SKU-X-001',
        cantidad: 10,
        qtyOpen: 10,
        precioUnitario: 1500,
        estado: 'confirmed',
      },
    ],
  });
  return pedidoId;
}

describe('sq-cancel worker (R24 P11.B)', () => {
  let candidatesRepo: ReturnType<typeof createSqCancelCandidatesRepository>;
  let outboxRepo: ReturnType<typeof createSapOutboxRepository>;
  const originalAdapterEnabled = process.env.SAP_ADAPTER_ENABLED;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    candidatesRepo = createSqCancelCandidatesRepository({ now: () => new Date() });
    candidatesRepo._fixtureReset();
    outboxRepo = createSapOutboxRepository();
    outboxRepo._fixtureReset();
    // Default: adapter deshabilitado en env -> shadow mode auto.
    delete process.env.SAP_ADAPTER_ENABLED;
  });

  afterEach(() => {
    vi.useRealTimers();
    if (typeof originalAdapterEnabled === 'string') {
      process.env.SAP_ADAPTER_ENABLED = originalAdapterEnabled;
    } else {
      delete process.env.SAP_ADAPTER_ENABLED;
    }
  });

  it('kill switch (enabled=false) devuelve skipped sin leer candidatos', async () => {
    seedPedido(candidatesRepo, { pedidoId: 'ped-01' });
    const worker = createSqCancelWorker({ candidatesRepo, outboxRepo });
    const r = await worker.tick({ enabled: false });
    expect(r.skipped).toBe('disabled');
    expect(r.candidatesCount).toBe(0);
    expect(r.enqueued).toBe(0);
    expect(await outboxRepo.listByState('pending')).toHaveLength(0);
  });

  it('SQ con 16d en confirmed sin factura -> encola pedido_cancelled (mode active)', async () => {
    seedPedido(candidatesRepo, {
      pedidoId: 'ped-16d',
      docNum: 600001,
      confirmedAt: daysAgo(16),
    });
    const worker = createSqCancelWorker({
      candidatesRepo,
      outboxRepo,
      adapterEnabled: () => true,
    });
    const r = await worker.tick({ ttlDays: 15 });
    expect(r.shadow).toBe(false);
    expect(r.candidatesCount).toBe(1);
    expect(r.enqueued).toBe(1);
    expect(r.skippedDupe).toBe(0);

    const pending = await outboxRepo.listByState('pending');
    expect(pending).toHaveLength(1);
    const entry = pending[0]!;
    expect(entry.aggregateType).toBe('pedido');
    expect(entry.aggregateId).toBe('ped-16d');
    expect(entry.eventType).toBe('pedido_cancelled');
    expect(entry.idempotencyKey).toMatch(/^sq-cancel:ped-16d:600001:\d{4}-\d{2}-\d{2}$/);
    expect((entry.payload as any).reason).toBe('sq_ttl_expired');
    expect((entry.payload as any).ageDays).toBe(16);
  });

  it('SQ con 16d pero CON factura -> excluir (skippedFactura)', async () => {
    seedPedido(candidatesRepo, {
      pedidoId: 'ped-fact',
      confirmedAt: daysAgo(16),
      hasFactura: true,
    });
    const worker = createSqCancelWorker({
      candidatesRepo,
      outboxRepo,
      adapterEnabled: () => true,
    });
    const r = await worker.tick({ ttlDays: 15 });
    expect(r.candidatesCount).toBe(1);
    expect(r.skippedFactura).toBe(1);
    expect(r.enqueued).toBe(0);
    expect(await outboxRepo.listByState('pending')).toHaveLength(0);
  });

  it('SQ 14d NO se cancela (bajo TTL estricto)', async () => {
    seedPedido(candidatesRepo, {
      pedidoId: 'ped-14d',
      confirmedAt: daysAgo(14),
    });
    const worker = createSqCancelWorker({
      candidatesRepo,
      outboxRepo,
      adapterEnabled: () => true,
    });
    const r = await worker.tick({ ttlDays: 15 });
    expect(r.candidatesCount).toBe(0);
    expect(r.enqueued).toBe(0);
  });

  it('SQ 15d exacto NO se cancela (comparacion estricta > legacy)', async () => {
    seedPedido(candidatesRepo, {
      pedidoId: 'ped-15d',
      confirmedAt: daysAgo(15),
    });
    const worker = createSqCancelWorker({
      candidatesRepo,
      outboxRepo,
      adapterEnabled: () => true,
    });
    const r = await worker.tick({ ttlDays: 15 });
    expect(r.candidatesCount).toBe(0);
  });

  it('SQ sin doc_num -> no es candidato (no viajo a SAP)', async () => {
    seedPedido(candidatesRepo, {
      pedidoId: 'ped-nodoc',
      docNum: null,
      confirmedAt: daysAgo(20),
    });
    const worker = createSqCancelWorker({
      candidatesRepo,
      outboxRepo,
      adapterEnabled: () => true,
    });
    const r = await worker.tick({ ttlDays: 15 });
    expect(r.candidatesCount).toBe(0);
  });

  it('SQ con state != confirmed -> no candidato', async () => {
    seedPedido(candidatesRepo, {
      pedidoId: 'ped-pending',
      state: 'pending',
      confirmedAt: daysAgo(20),
    });
    const worker = createSqCancelWorker({
      candidatesRepo,
      outboxRepo,
      adapterEnabled: () => true,
    });
    const r = await worker.tick({ ttlDays: 15 });
    expect(r.candidatesCount).toBe(0);
  });

  it('SQ sin lineas open-confirmed -> no candidato', async () => {
    seedPedido(candidatesRepo, {
      pedidoId: 'ped-nolines',
      confirmedAt: daysAgo(20),
      lines: [
        {
          lineId: 'L1',
          sku: 'SKU-A',
          cantidad: 5,
          qtyOpen: 0,
          precioUnitario: 100,
          estado: 'confirmed',
        },
        {
          lineId: 'L2',
          sku: 'SKU-B',
          cantidad: 3,
          qtyOpen: 3,
          precioUnitario: 100,
          estado: 'invoiced',
        },
      ],
    });
    const worker = createSqCancelWorker({
      candidatesRepo,
      outboxRepo,
      adapterEnabled: () => true,
    });
    const r = await worker.tick({ ttlDays: 15 });
    expect(r.candidatesCount).toBe(0);
  });

  it('shadow mode default (SAP_ADAPTER_ENABLED != true) NO encola', async () => {
    seedPedido(candidatesRepo, {
      pedidoId: 'ped-shadow',
      confirmedAt: daysAgo(20),
    });
    const worker = createSqCancelWorker({ candidatesRepo, outboxRepo });
    const r = await worker.tick({ ttlDays: 15 });
    expect(r.shadow).toBe(true);
    expect(r.candidatesCount).toBe(1);
    expect(r.enqueued).toBe(0);
    expect(await outboxRepo.listByState('pending')).toHaveLength(0);
  });

  it('shadow explicito=true tambien evita encolar aunque adapterEnabled=true', async () => {
    seedPedido(candidatesRepo, { pedidoId: 'ped-shadow-explicit', confirmedAt: daysAgo(20) });
    const worker = createSqCancelWorker({
      candidatesRepo,
      outboxRepo,
      adapterEnabled: () => true,
    });
    const r = await worker.tick({ ttlDays: 15, shadowMode: true });
    expect(r.shadow).toBe(true);
    expect(r.candidatesCount).toBe(1);
    expect(r.enqueued).toBe(0);
  });

  it('idempotencia intra-dia: 2 ticks seguidos NO duplican outbox', async () => {
    seedPedido(candidatesRepo, { pedidoId: 'ped-idem', confirmedAt: daysAgo(20) });
    const worker = createSqCancelWorker({
      candidatesRepo,
      outboxRepo,
      adapterEnabled: () => true,
    });
    const r1 = await worker.tick({ ttlDays: 15 });
    expect(r1.enqueued).toBe(1);
    const r2 = await worker.tick({ ttlDays: 15 });
    expect(r2.enqueued).toBe(0);
    expect(r2.skippedDupe).toBe(1);
    expect(await outboxRepo.listByState('pending')).toHaveLength(1);
  });

  it('idempotencia cross-dia: al siguiente dia tambien dedupe por aggregate UNIQUE', async () => {
    seedPedido(candidatesRepo, { pedidoId: 'ped-crossday', confirmedAt: daysAgo(20) });
    const worker = createSqCancelWorker({
      candidatesRepo,
      outboxRepo,
      adapterEnabled: () => true,
    });
    const r1 = await worker.tick({ ttlDays: 15 });
    expect(r1.enqueued).toBe(1);
    // Avanzar 1 dia.
    vi.setSystemTime(new Date(T0.getTime() + 24 * 60 * 60 * 1000));
    const r2 = await worker.tick({ ttlDays: 15 });
    // UNIQUE(aggregate_type, aggregate_id, event_type) impide re-encolar.
    expect(r2.enqueued).toBe(0);
    expect(r2.skippedDupe).toBe(1);
  });

  it('batch mixto: cancelables + bajo TTL + con factura en una corrida', async () => {
    seedPedido(candidatesRepo, { pedidoId: 'ped-a', confirmedAt: daysAgo(20) });
    seedPedido(candidatesRepo, { pedidoId: 'ped-b', confirmedAt: daysAgo(10) });
    seedPedido(candidatesRepo, {
      pedidoId: 'ped-c',
      confirmedAt: daysAgo(30),
      hasFactura: true,
    });
    seedPedido(candidatesRepo, { pedidoId: 'ped-d', confirmedAt: daysAgo(16) });
    const worker = createSqCancelWorker({
      candidatesRepo,
      outboxRepo,
      adapterEnabled: () => true,
    });
    const r = await worker.tick({ ttlDays: 15 });
    expect(r.candidatesCount).toBe(3); // a + c + d (b queda fuera por age)
    expect(r.enqueued).toBe(2); // a + d
    expect(r.skippedFactura).toBe(1); // c
    const pending = await outboxRepo.listByState('pending');
    const ids = pending.map((e) => e.aggregateId).sort();
    expect(ids).toEqual(['ped-a', 'ped-d']);
  });

  it('log integrity: candidates[] preserva openLines + totales', async () => {
    seedPedido(candidatesRepo, {
      pedidoId: 'ped-totals',
      confirmedAt: daysAgo(18),
      lines: [
        {
          lineId: 'L1',
          sku: 'SKU-A',
          cantidad: 10,
          qtyOpen: 7,
          precioUnitario: 100,
          estado: 'confirmed',
        },
        {
          lineId: 'L2',
          sku: 'SKU-B',
          cantidad: 5,
          qtyOpen: 5,
          precioUnitario: 200,
          estado: 'confirmed',
        },
        {
          lineId: 'L3',
          sku: 'SKU-C',
          cantidad: 2,
          qtyOpen: 2,
          precioUnitario: 999,
          estado: 'cancelled',
        },
      ],
    });
    const worker = createSqCancelWorker({
      candidatesRepo,
      outboxRepo,
      adapterEnabled: () => true,
    });
    const r = await worker.tick({ ttlDays: 15 });
    expect(r.candidatesCount).toBe(1);
    const c = r.candidates[0]!;
    // L3 cancelled queda fuera. Totales = 7*100 + 5*200 = 1700.
    expect(c.totalUnits).toBe(12);
    expect(c.totalArs).toBe(1700);
    expect(c.openLines.map((l) => l.sku).sort()).toEqual(['SKU-A', 'SKU-B']);
  });

  it('error en outbox NO corta el tick: continua con el siguiente', async () => {
    seedPedido(candidatesRepo, { pedidoId: 'ped-ok', confirmedAt: daysAgo(20) });
    seedPedido(candidatesRepo, { pedidoId: 'ped-bad', confirmedAt: daysAgo(20) });
    // Monkey-patch enqueue para fallar en ped-bad.
    const realEnqueue = outboxRepo.enqueue;
    outboxRepo.enqueue = async (input) => {
      if (input.aggregateId === 'ped-bad') {
        throw new Error('simulated_outbox_fail');
      }
      return realEnqueue(input);
    };
    const worker = createSqCancelWorker({
      candidatesRepo,
      outboxRepo,
      adapterEnabled: () => true,
    });
    const r = await worker.tick({ ttlDays: 15 });
    expect(r.candidatesCount).toBe(2);
    expect(r.enqueued).toBe(1);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]!.pedidoId).toBe('ped-bad');
    expect(r.errors[0]!.message).toBe('simulated_outbox_fail');
  });

  it('shadow mode NO llama a enqueue aunque haya candidatos con factura=false', async () => {
    seedPedido(candidatesRepo, { pedidoId: 'ped-shadow-call', confirmedAt: daysAgo(20) });
    let enqueueCalls = 0;
    const realEnqueue = outboxRepo.enqueue;
    outboxRepo.enqueue = async (input) => {
      enqueueCalls += 1;
      return realEnqueue(input);
    };
    const worker = createSqCancelWorker({ candidatesRepo, outboxRepo });
    const r = await worker.tick({ ttlDays: 15 });
    expect(r.shadow).toBe(true);
    expect(enqueueCalls).toBe(0);
    expect(r.candidatesCount).toBe(1);
  });

  it('respeta limit: 500 candidatos con limit=10 devuelve 10', async () => {
    for (let i = 0; i < 25; i += 1) {
      seedPedido(candidatesRepo, {
        pedidoId: `ped-mass-${String(i).padStart(3, '0')}`,
        confirmedAt: daysAgo(20),
      });
    }
    const worker = createSqCancelWorker({
      candidatesRepo,
      outboxRepo,
      adapterEnabled: () => true,
    });
    const r = await worker.tick({ ttlDays: 15, limit: 10 });
    expect(r.candidatesCount).toBe(10);
    expect(r.enqueued).toBe(10);
  });
});
