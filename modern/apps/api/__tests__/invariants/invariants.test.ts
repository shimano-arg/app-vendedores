import { describe, it, expect, beforeEach } from 'vitest';
import { createStockRepository, InsufficientStockError } from '../../src/repositories/stock.repository.js';
import { createPedidosTxRepository } from '../../src/repositories/pedidos-tx.repository.js';
import { createAsigRepository } from '../../src/repositories/asig.repository.js';
import { createWaitlistRepository } from '../../src/repositories/waitlist.repository.js';
import { createRepartoRepository } from '../../src/repositories/reparto.repository.js';
import { splitPedidoLine } from '@shimano/shared';

/**
 * Tests de invariantes (R14 Bloque B).
 *
 * 10 invariantes × 1-3 casos cada uno = 25+ tests. Cada test valida UN
 * invariante concreto del documento R14_BLOQUE_B_INVARIANTES.md.
 *
 * Modo fixture (sin DB) — el comportamiento debe ser idéntico al modo
 * Postgres porque el repo encapsula la lógica, no la DB.
 */

function freshRepos() {
  const stockRepo = createStockRepository();
  stockRepo._fixtureReset();
  const pedidosTxRepo = createPedidosTxRepository({ stockRepo });
  pedidosTxRepo._fixtureReset();
  const asigRepo = createAsigRepository({ stockRepo });
  asigRepo._fixtureReset();
  const waitlistRepo = createWaitlistRepository();
  waitlistRepo._fixtureReset();
  const repartoRepo = createRepartoRepository({ stockRepo, asigRepo });
  repartoRepo._fixtureReset();
  return { stockRepo, pedidosTxRepo, asigRepo, waitlistRepo, repartoRepo };
}

// ================================================================
// I1 — ASIG consumido reduce stock disponible
// ================================================================

describe('Invariante I1 — ASIG reduce stock disponible', () => {
  let repos: ReturnType<typeof freshRepos>;
  beforeEach(() => {
    repos = freshRepos();
  });

  it('assign(sku, 10) decrementa libre en 10', async () => {
    const before = await repos.stockRepo.getDisponible('SKU-DEMO-001');
    expect(before).toBe(50);

    const pedido = await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 10, precioUnitario: 100 }],
    });
    const linea = pedido.lineas[0]!;

    await repos.asigRepo.assign({
      pedidoId: pedido.id,
      pedidoLineaId: linea.id,
      sku: 'SKU-DEMO-001',
      qty: 10,
      byUserId: 'admin-1',
      isAdmin: true,
    });

    const after = await repos.stockRepo.getDisponible('SKU-DEMO-001');
    expect(after).toBe(40);
  });

  it('assign incrementa reservado por la misma qty', async () => {
    const pedido = await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
    });
    await repos.asigRepo.assign({
      pedidoId: pedido.id,
      pedidoLineaId: pedido.lineas[0]!.id,
      sku: 'SKU-DEMO-001',
      qty: 5,
      byUserId: 'admin-1',
      isAdmin: true,
    });
    const levels = await repos.stockRepo.getLevels('SKU-DEMO-001');
    expect(levels?.reservado).toBe(5);
    expect(levels?.libre).toBe(45);
  });

  it('assign con qty > libre falla con InsufficientStockError', async () => {
    const pedido = await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-005', cantidad: 10, precioUnitario: 100 }],
    });
    await expect(
      repos.asigRepo.assign({
        pedidoId: pedido.id,
        pedidoLineaId: pedido.lineas[0]!.id,
        sku: 'SKU-DEMO-005', // stock=3
        qty: 10,
        byUserId: 'admin-1',
        isAdmin: true,
      }),
    ).rejects.toBeInstanceOf(InsufficientStockError);
  });
});

// ================================================================
// I2 — Pedido confirmed reserva stock o genera backorder
// ================================================================

describe('Invariante I2 — confirm reserva stock o genera BO', () => {
  let repos: ReturnType<typeof freshRepos>;
  beforeEach(() => {
    repos = freshRepos();
  });

  it('confirm con stock suficiente: línea confirmed y libre -= qty', async () => {
    const pedido = await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 20, precioUnitario: 100 }],
    });
    const confirmed = await repos.pedidosTxRepo.confirm(pedido.id, {
      byVendorKey: 'vendedor-1',
      isAdmin: false,
    });
    expect(confirmed.state).toBe('confirmed');
    expect(confirmed.lineas[0]!.estado).toBe('confirmed');
    const libre = await repos.stockRepo.getDisponible('SKU-DEMO-001');
    expect(libre).toBe(50 - 20);
  });

  it('confirm sin stock: 1 línea backorder, libre sin cambios', async () => {
    // SKU-DEMO-003 fixture: libre=0.
    const pedido = await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-003', cantidad: 5, precioUnitario: 100 }],
    });
    const confirmed = await repos.pedidosTxRepo.confirm(pedido.id, {
      byVendorKey: 'vendedor-1',
      isAdmin: false,
    });
    expect(confirmed.lineas).toHaveLength(1);
    expect(confirmed.lineas[0]!.estado).toBe('backorder');
    const libre = await repos.stockRepo.getDisponible('SKU-DEMO-003');
    expect(libre).toBe(0);
  });

  it('confirm con split 0<disp<qty: 2 líneas confirmed+backorder', async () => {
    // SKU-DEMO-002 fixture: libre=10. Pido 15 → split 10 conf + 5 BO.
    const pedido = await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-002', cantidad: 15, precioUnitario: 200 }],
    });
    const confirmed = await repos.pedidosTxRepo.confirm(pedido.id, {
      byVendorKey: 'vendedor-1',
      isAdmin: false,
    });
    expect(confirmed.lineas).toHaveLength(2);
    const confirmedLine = confirmed.lineas.find((l) => l.estado === 'confirmed');
    const backorderLine = confirmed.lineas.find((l) => l.estado === 'backorder');
    expect(confirmedLine?.cantidad).toBe(10);
    expect(backorderLine?.cantidad).toBe(5);
    const libre = await repos.stockRepo.getDisponible('SKU-DEMO-002');
    expect(libre).toBe(0);
  });
});

// ================================================================
// I3 — Waitlist NO reserva stock
// ================================================================

describe('Invariante I3 — Waitlist no reserva stock', () => {
  let repos: ReturnType<typeof freshRepos>;
  beforeEach(() => {
    repos = freshRepos();
  });

  it('crear waitlist con items no toca libre/reservado', async () => {
    const before = await repos.stockRepo.getLevels('SKU-DEMO-001');
    await repos.waitlistRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      items: [{ sku: 'SKU-DEMO-001', cantidad: 20, precioUnitario: 100 }],
    });
    const after = await repos.stockRepo.getLevels('SKU-DEMO-001');
    expect(after?.libre).toBe(before?.libre);
    expect(after?.reservado).toBe(before?.reservado);
  });

  it('waitlist se materializa en pedido y RECIÉN ahí reserva stock al confirmar', async () => {
    const w = await repos.waitlistRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      items: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
    });
    const libreAntes = await repos.stockRepo.getDisponible('SKU-DEMO-001');
    expect(libreAntes).toBe(50);

    const pedido = await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [...w.items],
      source: 'waitlist',
    });
    await repos.waitlistRepo.markMaterialized(w.id, pedido.id, {
      byVendorKey: 'vendedor-1',
      isAdmin: false,
    });
    // Aún sin confirmar.
    const libreMid = await repos.stockRepo.getDisponible('SKU-DEMO-001');
    expect(libreMid).toBe(50);

    await repos.pedidosTxRepo.confirm(pedido.id, {
      byVendorKey: 'vendedor-1',
      isAdmin: false,
    });
    const libreDespues = await repos.stockRepo.getDisponible('SKU-DEMO-001');
    expect(libreDespues).toBe(45);
  });
});

// ================================================================
// I4 — Reparto consume ASIG, no vende
// ================================================================

describe('Invariante I4 — Reparto consume ASIG sin vender', () => {
  let repos: ReturnType<typeof freshRepos>;
  beforeEach(() => {
    repos = freshRepos();
  });

  it('markDelivered saca unidades de reservado pero no incrementa libre', async () => {
    const pedido = await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 10, precioUnitario: 100 }],
    });
    const asig = await repos.asigRepo.assign({
      pedidoId: pedido.id,
      pedidoLineaId: pedido.lineas[0]!.id,
      sku: 'SKU-DEMO-001',
      qty: 10,
      byUserId: 'admin-1',
      isAdmin: true,
    });
    const r = await repos.repartoRepo.create({
      ruta: 'CABA-01',
      fechaSalida: '2026-11-30',
    });
    const item = await repos.repartoRepo.addItem(r.id, asig.id, 10);
    const before = await repos.stockRepo.getLevels('SKU-DEMO-001');
    await repos.repartoRepo.markDelivered(item.id, 10);
    const after = await repos.stockRepo.getLevels('SKU-DEMO-001');
    expect(after?.reservado).toBe((before?.reservado ?? 0) - 10);
    expect(after?.libre).toBe(before?.libre); // NO vuelve a libre.
  });

  it('markDelivered NO cambia pedido.state a invoiced', async () => {
    const pedido = await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
    });
    const asig = await repos.asigRepo.assign({
      pedidoId: pedido.id,
      pedidoLineaId: pedido.lineas[0]!.id,
      sku: 'SKU-DEMO-001',
      qty: 5,
      byUserId: 'admin-1',
      isAdmin: true,
    });
    const r = await repos.repartoRepo.create({ ruta: 'CABA-02', fechaSalida: '2026-11-30' });
    const item = await repos.repartoRepo.addItem(r.id, asig.id, 5);
    await repos.repartoRepo.markDelivered(item.id, 5);
    const refreshed = await repos.pedidosTxRepo.getById(pedido.id);
    expect(refreshed?.state).not.toBe('invoiced'); // No vendemos desde reparto.
  });
});

// ================================================================
// I5 — Transaction boundary (atomicidad): si confirm falla, nada se persiste
// ================================================================

describe('Invariante I5 — atomicidad de confirm', () => {
  let repos: ReturnType<typeof freshRepos>;
  beforeEach(() => {
    repos = freshRepos();
  });

  it('confirm con pedido inexistente no crea artefactos', async () => {
    await expect(
      repos.pedidosTxRepo.confirm('does-not-exist', {
        byVendorKey: 'vendedor-1',
        isAdmin: false,
      }),
    ).rejects.toThrow(/not.?found/i);
  });

  it('cancel libera reserva (rollback semántico)', async () => {
    const pedido = await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 10, precioUnitario: 100 }],
    });
    await repos.pedidosTxRepo.confirm(pedido.id, {
      byVendorKey: 'vendedor-1',
      isAdmin: false,
    });
    const libreMid = await repos.stockRepo.getDisponible('SKU-DEMO-001');
    expect(libreMid).toBe(40);
    await repos.pedidosTxRepo.cancel(pedido.id, {
      byVendorKey: 'vendedor-1',
      isAdmin: false,
    });
    const libreFinal = await repos.stockRepo.getDisponible('SKU-DEMO-001');
    expect(libreFinal).toBe(50); // volvió al inicial.
  });
});

// ================================================================
// I6 — Idempotencia por syncBatchId
// ================================================================

describe('Invariante I6 — idempotencia por syncBatchId', () => {
  let repos: ReturnType<typeof freshRepos>;
  beforeEach(() => {
    repos = freshRepos();
  });

  it('dos creates con mismo syncBatchId devuelven el mismo id', async () => {
    const batchId = `batch-${Date.now()}`;
    const p1 = await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
      syncBatchId: batchId,
    });
    const p2 = await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 999, precioUnitario: 9 }],
      syncBatchId: batchId,
    });
    expect(p2.id).toBe(p1.id);
  });

  it('confirm es idempotente (segunda llamada no duplica reservas)', async () => {
    const pedido = await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 10, precioUnitario: 100 }],
    });
    await repos.pedidosTxRepo.confirm(pedido.id, {
      byVendorKey: 'vendedor-1',
      isAdmin: false,
    });
    const libre1 = await repos.stockRepo.getDisponible('SKU-DEMO-001');
    await repos.pedidosTxRepo.confirm(pedido.id, {
      byVendorKey: 'vendedor-1',
      isAdmin: false,
    });
    const libre2 = await repos.stockRepo.getDisponible('SKU-DEMO-001');
    expect(libre2).toBe(libre1);
  });

  it('confirm asigna order_number y lo preserva en segunda llamada', async () => {
    const pedido = await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 10, precioUnitario: 100 }],
    });
    const c1 = await repos.pedidosTxRepo.confirm(pedido.id, {
      byVendorKey: 'vendedor-1',
      isAdmin: false,
    });
    const c2 = await repos.pedidosTxRepo.confirm(pedido.id, {
      byVendorKey: 'vendedor-1',
      isAdmin: false,
    });
    expect(c1.orderNumber).toBeTypeOf('number');
    expect(c2.orderNumber).toBe(c1.orderNumber);
  });
});

// ================================================================
// I7 — Un solo source of truth (no doble escritura legacy SAP)
// ================================================================

describe('Invariante I7 — no duplicar writers SAP', () => {
  let repos: ReturnType<typeof freshRepos>;
  beforeEach(() => {
    repos = freshRepos();
  });

  it('confirm NO escribe SAP (no hay mecanismo de send)', () => {
    // El repo pedidosTx NO expone send-to-sap. Esto ya está garantizado
    // estructuralmente. Test de interfaz: la forma del repo no incluye
    // sendToSap ni emite side-effect fuera de PG.
    const keys = Object.keys(repos.pedidosTxRepo);
    expect(keys).not.toContain('sendToSap');
    expect(keys).not.toContain('syncToSap');
    expect(keys).not.toContain('submitToServiceLayer');
  });
});

// ================================================================
// I8 — splitPedidoLine edge cases
// ================================================================

describe('Invariante I8 — split por disponibilidad', () => {
  it('getDisp=0 → 100% backorder', () => {
    const result = splitPedidoLine(
      { sku: 'A', cantidad: 10, precioUnitario: 100 },
      () => 0,
    );
    expect(result).toHaveLength(1);
    expect(result[0]!.estado).toBe('backorder');
    expect(result[0]!.cantidad).toBe(10);
  });

  it('getDisp=qty → 100% confirmed', () => {
    const result = splitPedidoLine(
      { sku: 'A', cantidad: 10, precioUnitario: 100 },
      () => 10,
    );
    expect(result).toHaveLength(1);
    expect(result[0]!.estado).toBe('confirmed');
  });

  it('getDisp > qty → 100% confirmed (sobrante queda en stock)', () => {
    const result = splitPedidoLine(
      { sku: 'A', cantidad: 10, precioUnitario: 100 },
      () => 100,
    );
    expect(result).toHaveLength(1);
    expect(result[0]!.estado).toBe('confirmed');
  });

  it('0 < getDisp < qty → split 2 líneas', () => {
    const result = splitPedidoLine(
      { sku: 'A', cantidad: 10, precioUnitario: 100 },
      () => 3,
    );
    expect(result).toHaveLength(2);
    const confirmed = result.find((l) => l.estado === 'confirmed');
    const backorder = result.find((l) => l.estado === 'backorder');
    expect(confirmed?.cantidad).toBe(3);
    expect(backorder?.cantidad).toBe(7);
  });

  it('qty=0 → sin líneas', () => {
    const result = splitPedidoLine(
      { sku: 'A', cantidad: 0, precioUnitario: 100 },
      () => 10,
    );
    expect(result).toHaveLength(0);
  });
});

// ================================================================
// I9 — ASIG es MANUAL del admin, no automática
// ================================================================

describe('Invariante I9 — ASIG manual admin-only', () => {
  let repos: ReturnType<typeof freshRepos>;
  beforeEach(() => {
    repos = freshRepos();
  });

  it('vendedor NO puede assign (isAdmin=false → permission denied)', async () => {
    const pedido = await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
    });
    await expect(
      repos.asigRepo.assign({
        pedidoId: pedido.id,
        pedidoLineaId: pedido.lineas[0]!.id,
        sku: 'SKU-DEMO-001',
        qty: 5,
        byUserId: 'vendedor-1',
        isAdmin: false,
      }),
    ).rejects.toThrow(/permission_denied/);
  });

  it('confirm con stock no setea estado=asig (I9: asig solo manual)', async () => {
    const pedido = await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
    });
    const confirmed = await repos.pedidosTxRepo.confirm(pedido.id, {
      byVendorKey: 'vendedor-1',
      isAdmin: false,
    });
    expect(confirmed.lineas[0]!.estado).toBe('confirmed');
    expect(confirmed.lineas[0]!.estado).not.toBe('asig');
  });
});

// ================================================================
// I10 — Vendedor NO confirma pedido de otro vendedor
// ================================================================

describe('Invariante I10 — aislamiento por vendedor', () => {
  let repos: ReturnType<typeof freshRepos>;
  beforeEach(() => {
    repos = freshRepos();
  });

  it('vendedor-2 no puede confirm pedido de vendedor-1', async () => {
    const pedido = await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
    });
    await expect(
      repos.pedidosTxRepo.confirm(pedido.id, {
        byVendorKey: 'vendedor-2',
        isAdmin: false,
      }),
    ).rejects.toThrow(/access_denied/);
  });

  it('admin SÍ puede confirm cualquier pedido', async () => {
    const pedido = await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
    });
    const confirmed = await repos.pedidosTxRepo.confirm(pedido.id, {
      byVendorKey: 'ignored-key',
      isAdmin: true,
    });
    expect(confirmed.state).toBe('confirmed');
  });

  it('listByVendor(null, isAdmin=false) devuelve []', async () => {
    await repos.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
    });
    const list = await repos.pedidosTxRepo.listByVendor(null, false);
    expect(list).toEqual([]);
  });

  it('waitlist: vendedor-2 no puede materializar waitlist de vendedor-1', async () => {
    const w = await repos.waitlistRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      items: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 100 }],
    });
    await expect(
      repos.waitlistRepo.markMaterialized(w.id, 'pedido-fake', {
        byVendorKey: 'vendedor-2',
        isAdmin: false,
      }),
    ).rejects.toThrow(/access_denied/);
  });
});
