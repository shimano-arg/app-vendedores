import { describe, it, expect, beforeEach } from 'vitest';
import { createSapOutboxRepository } from '../../src/repositories/sap-outbox.repository';
import { createMockSapAdapter } from '../../src/sap/adapter';
import {
  createSapOutboxWorker,
  cleanupExpiredClaims,
  createCleanupScheduler,
} from '../../src/workers/sap-outbox-worker';

/**
 * R24 P1.B — SAP claim_token recovery behavior.
 *
 * Valida que el cleanup scheduled libera claims zombies y permite al
 * siguiente tick re-reclamar el row. El worker zombie se simula
 * escribiendo un claim con `claim_expires_at` en el pasado.
 *
 * Casos cubiertos:
 *   [R1] Claim expirado -> cleanupExpiredClaims() libera el row.
 *   [R2] Zombie worker: claim set, expira, cleanup corre, otro worker
 *        retoma y procesa OK.
 *   [R3] cleanupExpiredClaims es idempotente: segundas invocaciones
 *        sobre el mismo row liberado retornan 0.
 *   [R4] createCleanupScheduler ejecuta sweeps periodicos y stop()
 *        termina limpio.
 *   [R5] Rows legacy sin claim_token (NULL en ambas columnas) son
 *        ignorados por cleanup (compat).
 *
 * Fixture-mode; no corre SAP real.
 */

describe('R24 P1.B — claim_token recovery (fixture mode)', () => {
  let outboxRepo: ReturnType<typeof createSapOutboxRepository>;

  beforeEach(() => {
    outboxRepo = createSapOutboxRepository();
    outboxRepo._fixtureReset();
  });

  it('[R1] claim expirado: cleanupExpiredClaims libera row a pending', async () => {
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p-R1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-R1',
      payload: {},
    });
    // Claim con TTL muy corto (10ms) para simular expiracion.
    await outboxRepo.claimPending(1, {
      token: '11111111-1111-4111-8111-aaaaaaaaaaaa',
      ttlMs: 10,
      workerId: 'zombie',
    });
    // Esperamos que expire.
    await new Promise((r) => setTimeout(r, 30));
    // Cleanup libera.
    const released = await cleanupExpiredClaims(outboxRepo);
    expect(released).toBe(1);
    // Row vuelve a pending con claim_* NULL.
    const pending = await outboxRepo.listByState('pending');
    expect(pending.length).toBe(1);
    expect(pending[0]!.claimToken).toBeNull();
    expect(pending[0]!.claimExpiresAt).toBeNull();
    expect(pending[0]!.claimWorkerId).toBeNull();
  });

  it('[R2] zombie worker: claim, expira, cleanup, worker-B retoma y ack', async () => {
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p-R2',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-R2',
      payload: {},
    });
    // Worker zombie reclama pero nunca responde.
    const zombieClaim = await outboxRepo.claimPending(1, {
      token: '22222222-2222-4222-8222-bbbbbbbbbbbb',
      ttlMs: 10,
      workerId: 'zombie',
    });
    expect(zombieClaim.length).toBe(1);
    // Se le muere el proceso. Pasa el tiempo.
    await new Promise((r) => setTimeout(r, 30));
    // Cleanup corre.
    const released = await cleanupExpiredClaims(outboxRepo);
    expect(released).toBe(1);
    // Worker-B toma y procesa.
    const adapterB = createMockSapAdapter('success');
    const wB = createSapOutboxWorker(
      { outboxRepo, adapter: adapterB },
      { workerId: 'B', claimTokenTtlMs: 60_000 },
    );
    const rB = await wB.tick();
    expect(rB.claimed).toBe(1);
    expect(rB.acknowledged).toBe(1);
    // El row quedo acknowledged.
    const acked = await outboxRepo.listByState('acknowledged');
    expect(acked.length).toBe(1);
    expect(acked[0]!.claimToken).toBeNull();
  });

  it('[R3] cleanup es idempotente: segunda invocacion retorna 0', async () => {
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p-R3',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-R3',
      payload: {},
    });
    await outboxRepo.claimPending(1, {
      token: '33333333-3333-4333-8333-cccccccccccc',
      ttlMs: 10,
      workerId: 'A',
    });
    await new Promise((r) => setTimeout(r, 30));
    const first = await cleanupExpiredClaims(outboxRepo);
    expect(first).toBe(1);
    const second = await cleanupExpiredClaims(outboxRepo);
    expect(second).toBe(0);
    // Y una tercera para extra confianza.
    const third = await cleanupExpiredClaims(outboxRepo);
    expect(third).toBe(0);
  });

  it('[R4] createCleanupScheduler ejecuta sweeps y stop() es graceful', async () => {
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p-R4',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-R4',
      payload: {},
    });
    await outboxRepo.claimPending(1, {
      token: '44444444-4444-4444-8444-dddddddddddd',
      ttlMs: 5,
      workerId: 'A',
    });
    await new Promise((r) => setTimeout(r, 20));
    const sweeps: number[] = [];
    const scheduler = createCleanupScheduler(outboxRepo, {
      intervalMs: 30,
      onSweep: (n) => sweeps.push(n),
    });
    // Esperamos un par de sweeps.
    await new Promise((r) => setTimeout(r, 120));
    await scheduler.stop();
    // Al menos un sweep liberó 1 row; el resto puede ser 0 (idempotencia).
    expect(sweeps.length).toBeGreaterThanOrEqual(1);
    const totalReleased = sweeps.reduce((a, b) => a + b, 0);
    expect(totalReleased).toBe(1);
    const pending = await outboxRepo.listByState('pending');
    expect(pending.length).toBe(1);
  });

  it('[R5] rows legacy sin claim_token son ignorados por cleanup', async () => {
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p-R5',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-R5',
      payload: {},
    });
    // El row inicia con claimToken=NULL (legacy equivalent).
    const released = await cleanupExpiredClaims(outboxRepo);
    expect(released).toBe(0);
    const pending = await outboxRepo.listByState('pending');
    expect(pending.length).toBe(1);
    expect(pending[0]!.claimToken).toBeNull();
  });
});
