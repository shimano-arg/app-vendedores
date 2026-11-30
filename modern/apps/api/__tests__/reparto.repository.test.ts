import { describe, it, expect, beforeEach } from 'vitest';
import { createStockRepository } from '../src/repositories/stock.repository.js';
import { createAsigRepository } from '../src/repositories/asig.repository.js';
import { createPedidosTxRepository } from '../src/repositories/pedidos-tx.repository.js';
import {
  createRepartoRepository,
  RepartoNotFoundError,
  RepartoItemNotFoundError,
} from '../src/repositories/reparto.repository.js';

describe('RepartoRepository (fixture mode)', () => {
  let stockRepo: ReturnType<typeof createStockRepository>;
  let asigRepo: ReturnType<typeof createAsigRepository>;
  let pedidosRepo: ReturnType<typeof createPedidosTxRepository>;
  let repartoRepo: ReturnType<typeof createRepartoRepository>;

  beforeEach(() => {
    stockRepo = createStockRepository();
    stockRepo._fixtureReset();
    asigRepo = createAsigRepository({ stockRepo });
    asigRepo._fixtureReset();
    pedidosRepo = createPedidosTxRepository({ stockRepo });
    pedidosRepo._fixtureReset();
    repartoRepo = createRepartoRepository({ stockRepo, asigRepo });
    repartoRepo._fixtureReset();
  });

  async function newPedidoWithAsig(qty = 5) {
    const p = await pedidosRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: qty, precioUnitario: 100 }],
    });
    const asig = await asigRepo.assign({
      pedidoId: p.id,
      pedidoLineaId: p.lineas[0]!.id,
      sku: 'SKU-DEMO-001',
      qty,
      byUserId: 'admin-1',
      isAdmin: true,
    });
    return { pedido: p, asig };
  }

  it('create devuelve reparto planificado', async () => {
    const r = await repartoRepo.create({ ruta: 'CABA-01', fechaSalida: '2026-11-30' });
    expect(r.ruta).toBe('CABA-01');
    expect(r.state).toBe('planificado');
    expect(r.choferId).toBeNull();
  });

  it('create acepta choferId', async () => {
    const r = await repartoRepo.create({
      ruta: 'GBA-01',
      choferId: 'chofer-1',
      fechaSalida: '2026-11-30',
    });
    expect(r.choferId).toBe('chofer-1');
  });

  it('addItem registra con qtyAEntregar', async () => {
    const { asig } = await newPedidoWithAsig(5);
    const r = await repartoRepo.create({ ruta: 'A', fechaSalida: '2026-11-30' });
    const item = await repartoRepo.addItem(r.id, asig.id, 5);
    expect(item.qtyAEntregar).toBe(5);
    expect(item.qtyEntregada).toBe(0);
  });

  it('addItem con qty > pendiente → error', async () => {
    const { asig } = await newPedidoWithAsig(3);
    const r = await repartoRepo.create({ ruta: 'A', fechaSalida: '2026-11-30' });
    await expect(repartoRepo.addItem(r.id, asig.id, 10)).rejects.toThrow();
  });

  it('addItem con repartoId inexistente → RepartoNotFoundError', async () => {
    const { asig } = await newPedidoWithAsig(3);
    await expect(repartoRepo.addItem('fake', asig.id, 1)).rejects.toBeInstanceOf(
      RepartoNotFoundError,
    );
  });

  it('markDelivered commit stock reservado (no vuelve a libre)', async () => {
    const { asig } = await newPedidoWithAsig(5);
    const r = await repartoRepo.create({ ruta: 'A', fechaSalida: '2026-11-30' });
    const item = await repartoRepo.addItem(r.id, asig.id, 5);
    const libreBefore = await stockRepo.getDisponible('SKU-DEMO-001');
    await repartoRepo.markDelivered(item.id, 5);
    const libreAfter = await stockRepo.getDisponible('SKU-DEMO-001');
    expect(libreAfter).toBe(libreBefore); // libre no cambia tras entrega.
    const levels = await stockRepo.getLevels('SKU-DEMO-001');
    expect(levels?.reservado).toBe(0);
  });

  it('markDelivered parcial deja entregado_at=null', async () => {
    const { asig } = await newPedidoWithAsig(10);
    const r = await repartoRepo.create({ ruta: 'A', fechaSalida: '2026-11-30' });
    const item = await repartoRepo.addItem(r.id, asig.id, 10);
    const result = await repartoRepo.markDelivered(item.id, 4);
    expect(result.entregadoAt).toBeNull();
    expect(result.qtyEntregada).toBe(4);
  });

  it('markDelivered total setea entregado_at', async () => {
    const { asig } = await newPedidoWithAsig(3);
    const r = await repartoRepo.create({ ruta: 'A', fechaSalida: '2026-11-30' });
    const item = await repartoRepo.addItem(r.id, asig.id, 3);
    const result = await repartoRepo.markDelivered(item.id, 3);
    expect(result.entregadoAt).toBeTypeOf('string');
  });

  it('markDelivered sobre-entrega → error', async () => {
    const { asig } = await newPedidoWithAsig(3);
    const r = await repartoRepo.create({ ruta: 'A', fechaSalida: '2026-11-30' });
    const item = await repartoRepo.addItem(r.id, asig.id, 3);
    await expect(repartoRepo.markDelivered(item.id, 10)).rejects.toThrow(/overdeliver/);
  });

  it('markDelivered con item inexistente → RepartoItemNotFoundError', async () => {
    await expect(repartoRepo.markDelivered('fake', 1)).rejects.toBeInstanceOf(
      RepartoItemNotFoundError,
    );
  });

  it('listItems devuelve items del reparto', async () => {
    const { asig: a1 } = await newPedidoWithAsig(2);
    const { asig: a2 } = await newPedidoWithAsig(3);
    const r = await repartoRepo.create({ ruta: 'A', fechaSalida: '2026-11-30' });
    await repartoRepo.addItem(r.id, a1.id, 2);
    await repartoRepo.addItem(r.id, a2.id, 3);
    const items = await repartoRepo.listItems(r.id);
    expect(items).toHaveLength(2);
  });

  it('getById devuelve null para inexistente', async () => {
    expect(await repartoRepo.getById('nope')).toBeNull();
  });
});
