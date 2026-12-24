/**
 * R17 Frente C — Tests de comportamiento (idempotencia + concurrencia).
 *
 * Valida R17 §7 item 20 (idempotencia transversal) + §10:
 *   - notifications: (target_uid, idempotency_key) UNIQUE → re-send no duplica.
 *   - pedidos: syncBatchId dedup.
 *   - concurrencia: requests paralelos con misma key → 1 insert, N-1 skip.
 *   - absorcion BO: confirm 2x un pedido no duplica reservas de stock.
 *
 * Fixture-mode. Repos encapsulan la logica; comportamiento se mantiene en PG
 * via ON CONFLICT DO NOTHING + SELECT race-safe.
 */

import { describe, it, expect } from 'vitest';
import { createNotificationsRepository } from '../../src/repositories/notifications.repository.js';
import { createPedidosTxRepository } from '../../src/repositories/pedidos-tx.repository.js';
import { createStockRepository } from '../../src/repositories/stock.repository.js';
import { createBackorderRepository } from '../../src/repositories/backorder.repository.js';

function baseNotificationInput(idempotencyKey: string, targetUid = 'user-a') {
  return {
    idempotencyKey,
    type: 'pedido_confirmed' as const,
    channel: 'in_app' as const,
    targetUid,
    targetEmail: null,
    fromUid: 'admin',
    fromEmail: null,
    title: 'Pedido confirmado',
    body: null,
    payload: null,
  };
}

// ============================================================
// R17 §7.20 — Idempotencia notifications
// ============================================================

describe('R17 §7.20 — Idempotencia notifications', () => {
  it('mismo (targetUid, idempotencyKey) devuelve existing con created=false', async () => {
    const repo = createNotificationsRepository();
    const input = baseNotificationInput('k-001');
    const r1 = await repo.sendNotification(input);
    expect(r1.created).toBe(true);
    const r2 = await repo.sendNotification(input);
    expect(r2.created).toBe(false);
    expect(r2.notification.id).toBe(r1.notification.id);
  });

  it('mismo idempotencyKey pero distinto targetUid → inserta 2 registros', async () => {
    const repo = createNotificationsRepository();
    const r1 = await repo.sendNotification(baseNotificationInput('k-002', 'user-a'));
    const r2 = await repo.sendNotification(baseNotificationInput('k-002', 'user-b'));
    expect(r1.created).toBe(true);
    expect(r2.created).toBe(true);
    expect(r1.notification.id).not.toBe(r2.notification.id);
  });

  it('race: 10 requests paralelos con mismo key → 1 insert, 9 skip', async () => {
    const repo = createNotificationsRepository();
    const input = baseNotificationInput('k-race-010');
    const results = await Promise.all(
      Array.from({ length: 10 }, () => repo.sendNotification(input)),
    );
    const createds = results.filter((r) => r.created);
    const skippeds = results.filter((r) => !r.created);
    expect(createds.length).toBe(1);
    expect(skippeds.length).toBe(9);
    // Todos deben devolver la misma notif id.
    const ids = new Set(results.map((r) => r.notification.id));
    expect(ids.size).toBe(1);
  });

  it('idempotencyKey vacia es rechazada por schema (minLength 1)', async () => {
    const repo = createNotificationsRepository();
    await expect(repo.sendNotification(baseNotificationInput(''))).rejects.toThrow();
  });
});

// ============================================================
// R17 §7.20 — Idempotencia pedidos por syncBatchId
// ============================================================

describe('R17 §7.20 — Idempotencia pedidos (syncBatchId)', () => {
  it('create con mismo syncBatchId → devuelve pedido existente', async () => {
    const stockRepo = createStockRepository();
    stockRepo._fixtureReset();
    const repo = createPedidosTxRepository({ stockRepo });
    repo._fixtureReset();

    const input = {
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
      syncBatchId: 'batch-x001',
    };
    const p1 = await repo.create(input);
    const p2 = await repo.create(input);
    expect(p2.id).toBe(p1.id);
  });

  it('syncBatchId null no aplica idempotencia (crea nuevos)', async () => {
    const stockRepo = createStockRepository();
    stockRepo._fixtureReset();
    const repo = createPedidosTxRepository({ stockRepo });
    repo._fixtureReset();

    const input = {
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
    };
    const p1 = await repo.create(input);
    const p2 = await repo.create(input);
    expect(p2.id).not.toBe(p1.id);
  });
});

// ============================================================
// R17 §7.20 — Idempotencia confirm pedido (no duplica stock)
// ============================================================

describe('R17 §7.20 — Confirm pedido idempotente', () => {
  it('confirm 2x sobre mismo pedido reserva stock solo una vez', async () => {
    const stockRepo = createStockRepository();
    stockRepo._fixtureReset();
    const backorderRepo = createBackorderRepository();
    backorderRepo._fixtureReset();
    const repo = createPedidosTxRepository({ stockRepo, backorderRepo });
    repo._fixtureReset();

    const before = await stockRepo.getDisponible('SKU-DEMO-001');
    const p = await repo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 10, precioUnitario: 100 }],
    });
    await repo.confirm(p.id, { byVendorKey: 'admin', isAdmin: true });
    const afterFirst = await stockRepo.getDisponible('SKU-DEMO-001');
    expect(afterFirst).toBe(before - 10);

    // Segundo confirm: idempotente, no reserva de nuevo.
    await repo.confirm(p.id, { byVendorKey: 'admin', isAdmin: true });
    const afterSecond = await stockRepo.getDisponible('SKU-DEMO-001');
    expect(afterSecond).toBe(afterFirst);
  });

  it('confirm → confirm preserva mismo orderNumber (no reasigna)', async () => {
    const stockRepo = createStockRepository();
    stockRepo._fixtureReset();
    const backorderRepo = createBackorderRepository();
    backorderRepo._fixtureReset();
    const repo = createPedidosTxRepository({ stockRepo, backorderRepo });
    repo._fixtureReset();

    const p = await repo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 100 }],
    });
    const c1 = await repo.confirm(p.id, { byVendorKey: 'admin', isAdmin: true });
    const c2 = await repo.confirm(p.id, { byVendorKey: 'admin', isAdmin: true });
    expect(c2.orderNumber).toBe(c1.orderNumber);
    expect(c2.orderNumber).not.toBeNull();
  });
});

// ============================================================
// R17 §7.20 — Confirm idempotente secuencial (post-confirm)
// NOTA: concurrencia real (Promise.all) requiere FOR UPDATE del DB
// path. Fixture-mode no simula row-locks; la invariante DB se cubre
// en concurrency.test.ts via integration tests.
// ============================================================

describe('R17 §7.20 — Confirm idempotente: multiples llamadas seriadas', () => {
  it('5 confirms seriados sobre mismo pedido → orderNumber y stock inmutables', async () => {
    const stockRepo = createStockRepository();
    stockRepo._fixtureReset();
    const backorderRepo = createBackorderRepository();
    backorderRepo._fixtureReset();
    const repo = createPedidosTxRepository({ stockRepo, backorderRepo });
    repo._fixtureReset();

    const before = await stockRepo.getDisponible('SKU-DEMO-001');
    const p = await repo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
    });
    const first = await repo.confirm(p.id, { byVendorKey: 'admin', isAdmin: true });
    const nums: Array<number | null> = [first.orderNumber];
    for (let i = 0; i < 4; i++) {
      const r = await repo.confirm(p.id, { byVendorKey: 'admin', isAdmin: true });
      nums.push(r.orderNumber);
    }
    const uniqueNums = new Set(nums);
    expect(uniqueNums.size).toBe(1);
    const after = await stockRepo.getDisponible('SKU-DEMO-001');
    expect(after).toBe(before - 5);
  });
});
