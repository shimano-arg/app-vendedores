import { describe, it, expect, beforeEach } from 'vitest';
import { createWaitlistRepository } from '../../src/repositories/waitlist.repository';
import { createNotificationsRepository } from '../../src/repositories/notifications.repository';
import { createWaitlistTtlWorker } from '../../src/workers/waitlist-ttl-worker';

/**
 * R18 §10.2 — Waitlist TTL worker. Tests comportamiento.
 *
 * CRITICO: este worker NO BORRA waitlists. Solo detecta + notifica.
 * (feedback v974: Lista de Espera NO compromete stock).
 */

describe('waitlist TTL worker (R18 §10.2)', () => {
  let waitlistRepo: ReturnType<typeof createWaitlistRepository>;
  let notificationsRepo: ReturnType<typeof createNotificationsRepository>;

  beforeEach(() => {
    waitlistRepo = createWaitlistRepository();
    waitlistRepo._fixtureReset();
    notificationsRepo = createNotificationsRepository();
  });

  it('waitlist reciente NO disparan TTL', async () => {
    await waitlistRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      items: [{ sku: 'SKU-X', cantidad: 1, precioUnitario: 100 }],
    });
    const worker = createWaitlistTtlWorker(waitlistRepo, notificationsRepo);
    const r = await worker.tick({ olderDays: 7 });
    expect(r.detected).toBe(0);
    expect(r.notified).toBe(0);
  });

  it('waitlist materializadas no se detectan', async () => {
    const w = await waitlistRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      items: [{ sku: 'SKU-X', cantidad: 1, precioUnitario: 100 }],
    });
    waitlistRepo._fixtureBackdate(w.id, 30);
    await waitlistRepo.markMaterialized(w.id, 'p-123', { byVendorKey: 'v1', isAdmin: false });
    const worker = createWaitlistTtlWorker(waitlistRepo, notificationsRepo);
    const r = await worker.tick({ olderDays: 7 });
    expect(r.detected).toBe(0);
  });

  it('dryRun no genera notifications', async () => {
    const w = await waitlistRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      items: [{ sku: 'SKU-X', cantidad: 1, precioUnitario: 100 }],
    });
    waitlistRepo._fixtureBackdate(w.id, 10);
    const worker = createWaitlistTtlWorker(waitlistRepo, notificationsRepo);
    const r = await worker.tick({ olderDays: 7, dryRun: true });
    expect(r.detected).toBeGreaterThanOrEqual(1);
    expect(r.notified).toBe(0);
  });

  it('idempotencia: 2 ticks mismo dia no notifican 2x', async () => {
    const w = await waitlistRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      items: [{ sku: 'SKU-X', cantidad: 1, precioUnitario: 100 }],
    });
    waitlistRepo._fixtureBackdate(w.id, 10);
    const worker = createWaitlistTtlWorker(waitlistRepo, notificationsRepo);
    const r1 = await worker.tick({ olderDays: 7 });
    expect(r1.notified).toBeGreaterThanOrEqual(1);
    const r2 = await worker.tick({ olderDays: 7 });
    expect(r2.notified).toBe(0);
    expect(r2.skippedDupe).toBeGreaterThanOrEqual(1);
  });

  it('NO borra waitlists detectadas', async () => {
    const w = await waitlistRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      items: [{ sku: 'SKU-X', cantidad: 1, precioUnitario: 100 }],
    });
    waitlistRepo._fixtureBackdate(w.id, 10);
    const worker = createWaitlistTtlWorker(waitlistRepo, notificationsRepo);
    await worker.tick({ olderDays: 7 });
    const still = await waitlistRepo.getById(w.id);
    expect(still).not.toBeNull();
    expect(still?.id).toBe(w.id);
    expect(still?.materializedPedidoId).toBeNull();
  });

  it('listStaleWaitlists respeta limit', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const w = await waitlistRepo.create({
        vendedorId: 'v1',
        clienteId: `c${i}`,
        items: [{ sku: 'SKU-X', cantidad: 1, precioUnitario: 100 }],
      });
      ids.push(w.id);
    }
    for (const id of ids) waitlistRepo._fixtureBackdate(id, 10);
    const r = await waitlistRepo.listStaleWaitlists({ olderDays: 7, limit: 3 });
    expect(r.length).toBe(3);
  });

  it('olderDays negativo -> early return', async () => {
    await waitlistRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      items: [{ sku: 'SKU-X', cantidad: 1, precioUnitario: 100 }],
    });
    const r = await waitlistRepo.listStaleWaitlists({ olderDays: -1 });
    expect(r.length).toBe(0);
  });
});
