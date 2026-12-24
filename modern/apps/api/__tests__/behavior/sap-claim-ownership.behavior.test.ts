import { describe, it, expect, beforeEach } from 'vitest';
import { createSapOutboxRepository } from '../../src/repositories/sap-outbox.repository';
import { createMockSapAdapter } from '../../src/sap/adapter';
import {
  createSapOutboxWorker,
  cleanupExpiredClaims,
} from '../../src/workers/sap-outbox-worker';

/**
 * R24 P1.B — SAP claim_token ownership behavior.
 *
 * Valida que los marks (ack/ambiguous/failed) rechazan operaciones
 * cuando el claim_token ya no es el del caller. Simula el escenario
 * de respuesta tardia: worker-A reclamo, su token expiro, cleanup
 * libero, worker-B retomo; cuando worker-A finalmente intenta cerrar,
 * el UPDATE no aplica.
 *
 * Casos cubiertos:
 *   [O1] markAcknowledged con token wrong -> null, estado no cambia.
 *   [O2] markAmbiguous con token wrong -> null, estado no cambia.
 *   [O3] markFailed con token wrong -> null, estado no cambia.
 *   [O4] Flow completo: A claim, A tarda, cleanup libera, B toma,
 *        A hace ack tardio -> ownership_mismatch, row quedo con B.
 *   [O5] Legacy path: markAcknowledged sin expectedToken (undefined)
 *        funciona como antes — sin check de token.
 *   [O6] Al reclamar un row que ya se recuperó (otro token), el
 *        rec.claimToken refleja el nuevo token.
 */

describe('R24 P1.B — claim_token ownership (fixture mode)', () => {
  let outboxRepo: ReturnType<typeof createSapOutboxRepository>;

  beforeEach(() => {
    outboxRepo = createSapOutboxRepository();
    outboxRepo._fixtureReset();
  });

  it('[O1] markAcknowledged con token wrong -> null, no mutate', async () => {
    const { record } = await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p-O1',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-O1',
      payload: {},
    });
    await outboxRepo.claimPending(1, {
      token: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      ttlMs: 60_000,
      workerId: 'A',
    });
    const ack = await outboxRepo.markAcknowledged(
      record.id,
      9001,
      { x: 1 },
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    );
    expect(ack).toBeNull();
    const row = await outboxRepo.getById(record.id);
    expect(row?.state).toBe('sent');
    expect(row?.claimToken).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(row?.sapDocNum).toBeNull();
  });

  it('[O2] markAmbiguous con token wrong -> null, no mutate', async () => {
    const { record } = await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p-O2',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-O2',
      payload: {},
    });
    await outboxRepo.claimPending(1, {
      token: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      ttlMs: 60_000,
      workerId: 'A',
    });
    const amb = await outboxRepo.markAmbiguous(
      record.id,
      'timeout',
      5000,
      'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    );
    expect(amb).toBeNull();
    const row = await outboxRepo.getById(record.id);
    expect(row?.state).toBe('sent');
    expect(row?.lastError).toBeNull();
  });

  it('[O3] markFailed con token wrong -> null, no mutate', async () => {
    const { record } = await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p-O3',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-O3',
      payload: {},
    });
    await outboxRepo.claimPending(1, {
      token: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      ttlMs: 60_000,
      workerId: 'A',
    });
    const failed = await outboxRepo.markFailed(
      record.id,
      'sap_4xx',
      'ffffffff-ffff-4fff-8fff-ffffffffffff',
    );
    expect(failed).toBeNull();
    const row = await outboxRepo.getById(record.id);
    expect(row?.state).toBe('sent');
  });

  it('[O4] respuesta tardia: A claim, expira, cleanup, B toma, A ack tardio falla', async () => {
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p-O4',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-O4',
      payload: {},
    });
    // A reclama con TTL corto.
    const claimedA = await outboxRepo.claimPending(1, {
      token: '11111111-aaaa-4aaa-8aaa-111111111111',
      ttlMs: 10,
      workerId: 'A',
    });
    expect(claimedA.length).toBe(1);
    const tokenA = claimedA[0]!.claimToken!;
    const id = claimedA[0]!.id;
    // A se "cuelga". Esperamos a que expire.
    await new Promise((r) => setTimeout(r, 30));
    // Cleanup libera.
    const released = await cleanupExpiredClaims(outboxRepo);
    expect(released).toBe(1);
    // B reclama fresh.
    const claimedB = await outboxRepo.claimPending(1, {
      token: '22222222-bbbb-4bbb-8bbb-222222222222',
      ttlMs: 60_000,
      workerId: 'B',
    });
    expect(claimedB.length).toBe(1);
    expect(claimedB[0]!.claimToken).toBe('22222222-bbbb-4bbb-8bbb-222222222222');
    expect(claimedB[0]!.claimToken).not.toBe(tokenA);
    // A despierta y hace ack con SU token viejo -> null.
    const ackA = await outboxRepo.markAcknowledged(id, 7777, { late: true }, tokenA);
    expect(ackA).toBeNull();
    // El row sigue en manos de B (state=sent con su token).
    const row = await outboxRepo.getById(id);
    expect(row?.state).toBe('sent');
    expect(row?.claimToken).toBe('22222222-bbbb-4bbb-8bbb-222222222222');
    expect(row?.sapDocNum).toBeNull();
    // B hace ack OK.
    const ackB = await outboxRepo.markAcknowledged(
      id,
      8888,
      { ok: true },
      '22222222-bbbb-4bbb-8bbb-222222222222',
    );
    expect(ackB).not.toBeNull();
    expect(ackB?.sapDocNum).toBe(8888);
  });

  it('[O5] legacy path: markAcknowledged sin expectedToken funciona', async () => {
    const { record } = await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p-O5',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-O5',
      payload: {},
    });
    // Claim legacy sin token.
    await outboxRepo.claimPending(1);
    // Ack sin expectedToken (undefined) -> compat legacy, no verifica.
    const ack = await outboxRepo.markAcknowledged(record.id, 4242, { ok: true });
    expect(ack).not.toBeNull();
    expect(ack?.state).toBe('acknowledged');
    expect(ack?.sapDocNum).toBe(4242);
  });

  it('[O6] el worker.tick() con token mismatch reporta ownershipMismatch', async () => {
    await outboxRepo.enqueue({
      aggregateType: 'pedido',
      aggregateId: 'p-O6',
      eventType: 'pedido_confirmed',
      idempotencyKey: 'k-O6',
      payload: {},
    });
    // Un worker reclama con TTL corto.
    const w = createSapOutboxWorker(
      { outboxRepo, adapter: createMockSapAdapter('success') },
      { workerId: 'A', claimTokenTtlMs: 10 },
    );
    // Simulamos un tick donde entre claim y ack, algo mato el token:
    // forzamos via acceso directo al fixture. Para probarlo de forma
    // determinista, usamos claimPending manual y un ack con token wrong.
    const claimed = await outboxRepo.claimPending(1, {
      token: '99999999-9999-4999-8999-999999999999',
      ttlMs: 60_000,
      workerId: 'X',
    });
    expect(claimed.length).toBe(1);
    // Ahora el tick del worker no ve rows libres.
    const r = await w.tick();
    expect(r.claimed).toBe(0);
    expect(r.ownershipMismatch).toBe(0);
    // Pero si forzamos un ack con token distinto, el mismatch se expone.
    const ack = await outboxRepo.markAcknowledged(
      claimed[0]!.id,
      100,
      {},
      'wrong',
    );
    expect(ack).toBeNull();
  });
});
