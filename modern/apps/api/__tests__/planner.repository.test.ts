import { describe, it, expect, beforeEach } from 'vitest';
import { createPedidosTxRepository } from '../src/repositories/pedidos-tx.repository.js';
import { createStockRepository } from '../src/repositories/stock.repository.js';
import { createBackorderRepository } from '../src/repositories/backorder.repository.js';
import { createPlannerRepository } from '../src/repositories/planner.repository.js';

/**
 * R15 §9 — Tests unit del Planner repo en modo fixture (sin DB).
 *
 * Cada test crea un sub-set de pedidos y verifica la clasificación por columna
 * contra las reglas port de `planner-compute-column.js` v1037.
 */

function bootstrap() {
  const stockRepo = createStockRepository();
  stockRepo._fixtureReset();
  const backorderRepo = createBackorderRepository();
  backorderRepo._fixtureReset();
  const pedidosTxRepo = createPedidosTxRepository({ stockRepo, backorderRepo });
  pedidosTxRepo._fixtureReset();
  const plannerRepo = createPlannerRepository({ pedidosTxRepo });
  return { stockRepo, pedidosTxRepo, plannerRepo };
}

describe('Planner.listCards (fixture mode)', () => {
  let ctx: ReturnType<typeof bootstrap>;
  beforeEach(() => {
    ctx = bootstrap();
  });

  it('scope: admin ve pedidos de cualquier vendedor', async () => {
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 500 }],
    });
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-2',
      clienteId: 'cli-2',
      lineas: [{ sku: 'SKU-DEMO-002', cantidad: 1, precioUnitario: 1000 }],
    });
    const cards = await ctx.plannerRepo.listCards({
      query: {},
      byVendorKey: null,
      isAdmin: true,
    });
    expect(cards).toHaveLength(2);
  });

  it('scope: vendedor solo ve los suyos', async () => {
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 500 }],
    });
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-2',
      clienteId: 'cli-2',
      lineas: [{ sku: 'SKU-DEMO-002', cantidad: 1, precioUnitario: 1000 }],
    });
    const cards = await ctx.plannerRepo.listCards({
      query: {},
      byVendorKey: 'vendedor-1',
      isAdmin: false,
    });
    expect(cards).toHaveLength(1);
    expect(cards[0]?.vendedorId).toBe('vendedor-1');
  });

  it('scope: non-admin que pide otro vendedor → denied (lista vacía)', async () => {
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-2',
      clienteId: 'cli-2',
      lineas: [{ sku: 'SKU-DEMO-002', cantidad: 1, precioUnitario: 1000 }],
    });
    const cards = await ctx.plannerRepo.listCards({
      query: { vendedor: 'vendedor-2' },
      byVendorKey: 'vendedor-1',
      isAdmin: false,
    });
    expect(cards).toHaveLength(0);
  });

  it('pedido pending → columna lista_espera', async () => {
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 500 }],
    });
    const cards = await ctx.plannerRepo.listCards({
      query: {},
      byVendorKey: null,
      isAdmin: true,
    });
    expect(cards[0]?.column).toBe('lista_espera');
  });

  it('pedido confirmed sin docNum → oferta', async () => {
    const p = await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 500 }],
    });
    await ctx.pedidosTxRepo.confirm(p.id, { byVendorKey: 'vendedor-1', isAdmin: false });
    const cards = await ctx.plannerRepo.listCards({
      query: {},
      byVendorKey: null,
      isAdmin: true,
    });
    expect(cards[0]?.column).toBe('oferta');
    expect(cards[0]?.state).toBe('confirmed');
  });

  it('totales se calculan correctamente', async () => {
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-1',
      lineas: [
        { sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 500.5 },
        { sku: 'SKU-DEMO-002', cantidad: 3, precioUnitario: 200 },
      ],
    });
    const cards = await ctx.plannerRepo.listCards({
      query: {},
      byVendorKey: null,
      isAdmin: true,
    });
    expect(cards[0]?.linesCount).toBe(2);
    // 2 * 500.5 + 3 * 200 = 1001 + 600 = 1601.
    expect(cards[0]?.totalBrutoArs).toBe(1601);
    expect(cards[0]?.totalQtyOpen).toBe(5);
  });

  it('filtro column=oferta', async () => {
    const p1 = await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 500 }],
    });
    await ctx.pedidosTxRepo.confirm(p1.id, { byVendorKey: 'vendedor-1', isAdmin: false });
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-2',
      lineas: [{ sku: 'SKU-DEMO-002', cantidad: 1, precioUnitario: 1000 }],
    });
    const cards = await ctx.plannerRepo.listCards({
      query: { column: 'oferta' },
      byVendorKey: null,
      isAdmin: true,
    });
    expect(cards).toHaveLength(1);
    expect(cards.every((c) => c.column === 'oferta')).toBe(true);
  });

  it('filtro column=lista_espera excluye confirmed', async () => {
    const p1 = await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
    });
    await ctx.pedidosTxRepo.confirm(p1.id, { byVendorKey: 'vendedor-1', isAdmin: false });
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-2',
      lineas: [{ sku: 'SKU-DEMO-002', cantidad: 1, precioUnitario: 1 }],
    });
    const cards = await ctx.plannerRepo.listCards({
      query: { column: 'lista_espera' },
      byVendorKey: null,
      isAdmin: true,
    });
    expect(cards).toHaveLength(1);
    expect(cards[0]?.column).toBe('lista_espera');
  });

  it('non-admin sin vendorKey → lista vacía (defense-in-depth)', async () => {
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
    });
    const cards = await ctx.plannerRepo.listCards({
      query: {},
      byVendorKey: null,
      isAdmin: false,
    });
    expect(cards).toEqual([]);
  });
});

describe('Planner.board (fixture mode)', () => {
  let ctx: ReturnType<typeof bootstrap>;
  beforeEach(() => {
    ctx = bootstrap();
  });

  it('agrupa por columna + countByColumn consistente', async () => {
    // 2 pending (lista_espera) + 1 confirmed (oferta).
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-1',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
    });
    await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-2',
      lineas: [{ sku: 'SKU-DEMO-002', cantidad: 1, precioUnitario: 1 }],
    });
    const p3 = await ctx.pedidosTxRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cli-3',
      lineas: [{ sku: 'SKU-DEMO-004', cantidad: 1, precioUnitario: 1 }],
    });
    await ctx.pedidosTxRepo.confirm(p3.id, { byVendorKey: 'vendedor-1', isAdmin: false });

    const board = await ctx.plannerRepo.board({
      query: {},
      byVendorKey: null,
      isAdmin: true,
    });
    expect(board.total).toBe(3);
    expect(board.countByColumn.lista_espera).toBe(2);
    expect(board.countByColumn.oferta).toBe(1);
    expect(board.columns.lista_espera).toHaveLength(2);
    expect(board.columns.oferta).toHaveLength(1);
    expect(board.columns.facturar).toHaveLength(0);
    expect(board.asOf).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  });

  it('board vacío → todas las columnas en 0', async () => {
    const board = await ctx.plannerRepo.board({
      query: {},
      byVendorKey: null,
      isAdmin: true,
    });
    expect(board.total).toBe(0);
    for (const k of ['lista_espera', 'oferta', 'ordenes', 'facturar', 'cobrado'] as const) {
      expect(board.countByColumn[k]).toBe(0);
    }
  });
});
