import { describe, it, expect, beforeEach } from 'vitest';
import { createStockRepository } from '../src/repositories/stock.repository.js';
import { createPedidosTxRepository } from '../src/repositories/pedidos-tx.repository.js';
import { createAsigRepository } from '../src/repositories/asig.repository.js';

/**
 * Tests de concurrencia (fixture mode).
 *
 * El fixture es single-threaded dentro del Event Loop de Node; aún así
 * podemos validar interleaving por await de operaciones que reserven
 * el mismo SKU. El objetivo: documentar que la suma de reservas nunca
 * excede libre_inicial.
 *
 * En producción Postgres: SELECT ... FOR UPDATE del repo hace el lock
 * fila a fila. Estos tests prueban la semántica de "aborta si libre < qty"
 * del repo sin depender de MVCC.
 */

describe('Concurrencia fixture', () => {
  let stockRepo: ReturnType<typeof createStockRepository>;
  let pedidosRepo: ReturnType<typeof createPedidosTxRepository>;
  let asigRepo: ReturnType<typeof createAsigRepository>;
  beforeEach(() => {
    stockRepo = createStockRepository();
    stockRepo._fixtureReset();
    pedidosRepo = createPedidosTxRepository({ stockRepo });
    pedidosRepo._fixtureReset();
    asigRepo = createAsigRepository({ stockRepo });
    asigRepo._fixtureReset();
  });

  it('dos reserves sucesivas: la segunda ve el libre actualizado', async () => {
    await stockRepo.reserve('SKU-DEMO-001', '11', 30);
    expect(await stockRepo.getDisponible('SKU-DEMO-001')).toBe(20);
    await stockRepo.reserve('SKU-DEMO-001', '11', 20);
    expect(await stockRepo.getDisponible('SKU-DEMO-001')).toBe(0);
  });

  it('reserve que excede libre después de otra reserva falla', async () => {
    await stockRepo.reserve('SKU-DEMO-001', '11', 40);
    await expect(stockRepo.reserve('SKU-DEMO-001', '11', 20)).rejects.toThrow(/insufficient/);
  });

  it('reserve + release neto = 0 para el libre', async () => {
    await stockRepo.reserve('SKU-DEMO-001', '11', 15);
    await stockRepo.release('SKU-DEMO-001', '11', 15);
    expect(await stockRepo.getDisponible('SKU-DEMO-001')).toBe(50);
  });

  it('2 confirms secuenciales de pedidos distintos no se solapan', async () => {
    const p1 = await pedidosRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 30, precioUnitario: 1 }],
    });
    const p2 = await pedidosRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 20, precioUnitario: 1 }],
    });
    await pedidosRepo.confirm(p1.id, { byVendorKey: 'vendedor-1', isAdmin: false });
    await pedidosRepo.confirm(p2.id, { byVendorKey: 'vendedor-1', isAdmin: false });
    expect(await stockRepo.getDisponible('SKU-DEMO-001')).toBe(0);
  });

  it('tercer confirm sobre stock agotado → split al BO', async () => {
    const p1 = await pedidosRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 50, precioUnitario: 1 }],
    });
    await pedidosRepo.confirm(p1.id, { byVendorKey: 'vendedor-1', isAdmin: false });
    const p2 = await pedidosRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 10, precioUnitario: 1 }],
    });
    const c2 = await pedidosRepo.confirm(p2.id, { byVendorKey: 'vendedor-1', isAdmin: false });
    expect(c2.lineas[0]!.estado).toBe('backorder');
    expect(c2.lineas[0]!.cantidad).toBe(10);
  });

  it('assign + confirm sobre mismo SKU acumulan reservado', async () => {
    const p = await pedidosRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: 10, precioUnitario: 1 }],
    });
    // Assign manual 10.
    await asigRepo.assign({
      pedidoId: p.id,
      pedidoLineaId: p.lineas[0]!.id,
      sku: 'SKU-DEMO-001',
      qty: 10,
      byUserId: 'admin-1',
      isAdmin: true,
    });
    const levels = await stockRepo.getLevels('SKU-DEMO-001');
    expect(levels?.libre).toBe(40);
    expect(levels?.reservado).toBe(10);
  });

  it('release después de múltiples assigns libera parcialmente', async () => {
    const p = await pedidosRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [
        { sku: 'SKU-DEMO-001', cantidad: 10, precioUnitario: 1 },
        { sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 1 },
      ],
    });
    const a1 = await asigRepo.assign({
      pedidoId: p.id,
      pedidoLineaId: p.lineas[0]!.id,
      sku: 'SKU-DEMO-001',
      qty: 10,
      byUserId: 'admin-1',
      isAdmin: true,
    });
    const a2 = await asigRepo.assign({
      pedidoId: p.id,
      pedidoLineaId: p.lineas[1]!.id,
      sku: 'SKU-DEMO-001',
      qty: 5,
      byUserId: 'admin-1',
      isAdmin: true,
    });
    expect((await stockRepo.getLevels('SKU-DEMO-001'))?.libre).toBe(35);
    await asigRepo.release(a1.id, { isAdmin: true });
    expect((await stockRepo.getLevels('SKU-DEMO-001'))?.libre).toBe(45);
    await asigRepo.release(a2.id, { isAdmin: true });
    expect((await stockRepo.getLevels('SKU-DEMO-001'))?.libre).toBe(50);
  });

  it('crear waitlists en paralelo no colisiona', async () => {
    const promises: Promise<unknown>[] = [];
    for (let i = 0; i < 5; i++) {
      promises.push(
        pedidosRepo.create({
          vendedorId: 'vendedor-1',
          clienteId: 'cliente-a',
          lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
        }),
      );
    }
    const results = await Promise.all(promises);
    // IDs distintos.
    const ids = new Set((results as Array<{ id: string }>).map((p) => p.id));
    expect(ids.size).toBe(5);
  });
});
