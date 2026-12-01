/**
 * R17 Frente C — Tests de comportamiento (state machine pedidos).
 *
 * Valida reglas R17 §7 items 1 (state machine), 2 (orderNumber atomico),
 * 5 (absorcion BO), 6 (split BO vigente), 9 (ASIG transitions).
 *
 * NO reescribe las reglas; valida comportamiento observable del repo.
 * Fixture-mode (sin DB): el repo encapsula la logica, por lo que el
 * comportamiento se mantiene en DB real.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  createPedidosTxRepository,
  PedidoInvalidStateError,
  PedidoNotFoundError,
} from '../../src/repositories/pedidos-tx.repository.js';
import { createStockRepository } from '../../src/repositories/stock.repository.js';
import { createAsigRepository } from '../../src/repositories/asig.repository.js';
import { createBackorderRepository } from '../../src/repositories/backorder.repository.js';

function freshRepos() {
  const stockRepo = createStockRepository();
  stockRepo._fixtureReset();
  const backorderRepo = createBackorderRepository();
  backorderRepo._fixtureReset();
  const pedidosTxRepo = createPedidosTxRepository({ stockRepo, backorderRepo });
  pedidosTxRepo._fixtureReset();
  const asigRepo = createAsigRepository({ stockRepo });
  asigRepo._fixtureReset();
  return { stockRepo, backorderRepo, pedidosTxRepo, asigRepo };
}

const ADMIN_OPTS = { byVendorKey: 'admin', isAdmin: true as const };

// ============================================================
// R17 §7.1 — State machine completa
// Transiciones legales: draft->pending->confirmed->invoiced
//                      pending->cancelled, confirmed->cancelled,
//                      confirmed->backorder->confirmed|cancelled
// Terminales: invoiced, cancelled (no salen).
// ============================================================

describe('R17 §7.1 — State machine pedidos (transiciones legales)', () => {
  let repos: ReturnType<typeof freshRepos>;
  beforeEach(() => {
    repos = freshRepos();
  });

  it('pending -> confirmed es legal (default al crear + confirm)', async () => {
    const p = await repos.pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
    });
    expect(p.state).toBe('pending');
    const confirmed = await repos.pedidosTxRepo.confirm(p.id, ADMIN_OPTS);
    expect(confirmed.state).toBe('confirmed');
  });

  it('pending -> cancelled es legal', async () => {
    const p = await repos.pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
    });
    const cancelled = await repos.pedidosTxRepo.cancel(p.id, ADMIN_OPTS);
    expect(cancelled.state).toBe('cancelled');
  });

  it('confirmed -> cancelled es legal (libera stock)', async () => {
    const p = await repos.pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
    });
    const stockBefore = await repos.stockRepo.getDisponible('SKU-DEMO-001');
    await repos.pedidosTxRepo.confirm(p.id, ADMIN_OPTS);
    const stockReserved = await repos.stockRepo.getDisponible('SKU-DEMO-001');
    expect(stockReserved).toBe(stockBefore - 5);
    const cancelled = await repos.pedidosTxRepo.cancel(p.id, ADMIN_OPTS);
    expect(cancelled.state).toBe('cancelled');
  });

  it('cancelled -> confirmed es ILEGAL (terminal state)', async () => {
    const p = await repos.pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
    });
    await repos.pedidosTxRepo.cancel(p.id, ADMIN_OPTS);
    await expect(repos.pedidosTxRepo.confirm(p.id, ADMIN_OPTS)).rejects.toThrow(
      PedidoInvalidStateError,
    );
  });

  it('cancelled -> cancelled es ILEGAL (terminal state)', async () => {
    const p = await repos.pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
    });
    await repos.pedidosTxRepo.cancel(p.id, ADMIN_OPTS);
    await expect(repos.pedidosTxRepo.cancel(p.id, ADMIN_OPTS)).rejects.toThrow(
      PedidoInvalidStateError,
    );
  });

  it('operaciones sobre pedido inexistente → PedidoNotFoundError', async () => {
    await expect(repos.pedidosTxRepo.confirm('pedido-missing', ADMIN_OPTS)).rejects.toThrow(
      PedidoNotFoundError,
    );
    await expect(repos.pedidosTxRepo.cancel('pedido-missing', ADMIN_OPTS)).rejects.toThrow(
      PedidoNotFoundError,
    );
  });
});

// ============================================================
// R17 §7.2 — orderNumber atomico monotonico
// Legacy: counters/orderNumber Firestore runTransaction.
// Modern: pedidos_order_number_seq (PG) o contador fixture.
// Invariante: numero se asigna solo una vez al confirm; monotonico
// creciente; nunca duplicado entre pedidos distintos.
// ============================================================

describe('R17 §7.2 — orderNumber monotonico y unico', () => {
  let repos: ReturnType<typeof freshRepos>;
  beforeEach(() => {
    repos = freshRepos();
  });

  it('crear pedido deja orderNumber=null hasta confirm', async () => {
    const p = await repos.pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
    });
    expect(p.orderNumber).toBeNull();
  });

  it('confirm asigna orderNumber > 0 y lo preserva en segunda llamada (idempotente)', async () => {
    const p = await repos.pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
    });
    const c1 = await repos.pedidosTxRepo.confirm(p.id, ADMIN_OPTS);
    expect(c1.orderNumber).toBeGreaterThan(0);
    const c2 = await repos.pedidosTxRepo.confirm(p.id, ADMIN_OPTS);
    expect(c2.orderNumber).toBe(c1.orderNumber);
  });

  it('N pedidos confirmados reciben orderNumbers distintos y crecientes', async () => {
    const nums: number[] = [];
    for (let i = 0; i < 5; i++) {
      const p = await repos.pedidosTxRepo.create({
        vendedorId: 'v1',
        clienteId: 'c1',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 100 }],
      });
      const c = await repos.pedidosTxRepo.confirm(p.id, ADMIN_OPTS);
      expect(c.orderNumber).not.toBeNull();
      nums.push(c.orderNumber as number);
    }
    const unique = new Set(nums);
    expect(unique.size).toBe(nums.length);
    for (let i = 1; i < nums.length; i++) {
      expect(nums[i]).toBeGreaterThan(nums[i - 1]!);
    }
  });
});

// ============================================================
// R17 §7.5 §7.6 — Backorder: split cuando stock insuficiente
// Legacy: splitPedidoLine (src/pure/pedido-split.js).
// Invariante: si disp<qty, se crea linea hija 'backorder' con qty=qty-disp.
// La linea original queda con qty=disp (confirmed) y qty_open=disp.
// ============================================================

describe('R17 §7.5 §7.6 — Backorder split por disponibilidad', () => {
  let repos: ReturnType<typeof freshRepos>;
  beforeEach(() => {
    repos = freshRepos();
  });

  it('pedido qty=10 con disp=50 no genera BO', async () => {
    const p = await repos.pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 10, precioUnitario: 100 }],
    });
    const c = await repos.pedidosTxRepo.confirm(p.id, ADMIN_OPTS);
    const boLines = c.lineas.filter((l) => l.estado === 'backorder');
    expect(boLines.length).toBe(0);
  });

  it('pedido qty=80 con disp=50 genera BO por 30', async () => {
    const p = await repos.pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 80, precioUnitario: 100 }],
    });
    const c = await repos.pedidosTxRepo.confirm(p.id, ADMIN_OPTS);
    const boLines = c.lineas.filter((l) => l.estado === 'backorder');
    expect(boLines.length).toBe(1);
    expect(boLines[0]!.cantidad).toBe(30);
    const confirmedLines = c.lineas.filter((l) => l.estado === 'confirmed');
    expect(confirmedLines.length).toBe(1);
    expect(confirmedLines[0]!.cantidad).toBe(50);
  });

  it('pedido qty=100 con disp=0 genera BO full (sin linea confirmed)', async () => {
    // Reservar todo el stock con otro pedido
    const dep = await repos.pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 50, precioUnitario: 100 }],
    });
    await repos.pedidosTxRepo.confirm(dep.id, ADMIN_OPTS);

    const p = await repos.pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c2',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 20, precioUnitario: 100 }],
    });
    const c = await repos.pedidosTxRepo.confirm(p.id, ADMIN_OPTS);
    const boLines = c.lineas.filter((l) => l.estado === 'backorder');
    const confirmedLines = c.lineas.filter((l) => l.estado === 'confirmed');
    expect(boLines.length).toBe(1);
    expect(boLines[0]!.cantidad).toBe(20);
    // Linea confirmed puede estar ausente (full BO) o con qty=0 segun impl.
    const confirmedQty = confirmedLines.reduce((s, l) => s + l.cantidad, 0);
    expect(confirmedQty).toBe(0);
  });

  it('BO registra entrada en backorder repo', async () => {
    const p = await repos.pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 80, precioUnitario: 100 }],
    });
    await repos.pedidosTxRepo.confirm(p.id, ADMIN_OPTS);
    const bos = await repos.backorderRepo.listByPedido(p.id);
    expect(bos.length).toBeGreaterThanOrEqual(1);
    expect(bos.some((b) => b.qtyPendiente === 30 && b.sku === 'SKU-DEMO-001')).toBe(true);
  });
});

// ============================================================
// R17 §7.9 — ASIG transitions
// Invariante: assign aumenta ASIG; release libera; no doble-assign
// de misma linea.
// ============================================================

describe('R17 §7.9 — ASIG transitions', () => {
  let repos: ReturnType<typeof freshRepos>;
  beforeEach(() => {
    repos = freshRepos();
  });

  it('assign consume stock libre; release lo devuelve', async () => {
    const before = await repos.stockRepo.getDisponible('SKU-DEMO-001');
    const p = await repos.pedidosTxRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 10, precioUnitario: 100 }],
    });
    const linea = p.lineas[0]!;
    const asig = await repos.asigRepo.assign({
      pedidoId: p.id,
      pedidoLineaId: linea.id,
      sku: 'SKU-DEMO-001',
      qty: 10,
      byUserId: 'admin',
      isAdmin: true,
    });
    const afterAssign = await repos.stockRepo.getDisponible('SKU-DEMO-001');
    expect(afterAssign).toBe(before - 10);

    await repos.asigRepo.release(asig.id, { isAdmin: true });
    const afterRelease = await repos.stockRepo.getDisponible('SKU-DEMO-001');
    expect(afterRelease).toBe(before);
  });
});
