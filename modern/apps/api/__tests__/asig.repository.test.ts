import { describe, it, expect, beforeEach } from 'vitest';
import { createStockRepository } from '../src/repositories/stock.repository.js';
import {
  createAsigRepository,
  AsigPermissionError,
  AsigNotFoundError,
} from '../src/repositories/asig.repository.js';
import { createPedidosTxRepository } from '../src/repositories/pedidos-tx.repository.js';

describe('AsigRepository (fixture mode)', () => {
  let stockRepo: ReturnType<typeof createStockRepository>;
  let asigRepo: ReturnType<typeof createAsigRepository>;
  let pedidosRepo: ReturnType<typeof createPedidosTxRepository>;

  beforeEach(() => {
    stockRepo = createStockRepository();
    stockRepo._fixtureReset();
    asigRepo = createAsigRepository({ stockRepo });
    asigRepo._fixtureReset();
    pedidosRepo = createPedidosTxRepository({ stockRepo });
    pedidosRepo._fixtureReset();
  });

  async function newPedido(qty = 5) {
    return pedidosRepo.create({
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      lineas: [{ sku: 'SKU-DEMO-001', cantidad: qty, precioUnitario: 100 }],
    });
  }

  describe('assign', () => {
    it('admin crea asignación', async () => {
      const pedido = await newPedido();
      const rec = await asigRepo.assign({
        pedidoId: pedido.id,
        pedidoLineaId: pedido.lineas[0]!.id,
        sku: 'SKU-DEMO-001',
        qty: 3,
        byUserId: 'admin-1',
        isAdmin: true,
      });
      expect(rec.qtyAsignada).toBe(3);
      expect(rec.qtyEntregada).toBe(0);
      expect(rec.assignedBy).toBe('admin-1');
      expect(rec.releasedAt).toBeNull();
    });

    it('decrementa libre', async () => {
      const pedido = await newPedido();
      await asigRepo.assign({
        pedidoId: pedido.id,
        pedidoLineaId: pedido.lineas[0]!.id,
        sku: 'SKU-DEMO-001',
        qty: 7,
        byUserId: 'admin-1',
        isAdmin: true,
      });
      expect(await stockRepo.getDisponible('SKU-DEMO-001')).toBe(43);
    });

    it('vendedor no admin → AsigPermissionError', async () => {
      const pedido = await newPedido();
      await expect(
        asigRepo.assign({
          pedidoId: pedido.id,
          pedidoLineaId: pedido.lineas[0]!.id,
          sku: 'SKU-DEMO-001',
          qty: 1,
          byUserId: 'vendedor-1',
          isAdmin: false,
        }),
      ).rejects.toBeInstanceOf(AsigPermissionError);
    });

    it('deposito default = 11', async () => {
      const pedido = await newPedido();
      const rec = await asigRepo.assign({
        pedidoId: pedido.id,
        pedidoLineaId: pedido.lineas[0]!.id,
        sku: 'SKU-DEMO-001',
        qty: 1,
        byUserId: 'admin-1',
        isAdmin: true,
      });
      expect(rec.deposito).toBe('11');
    });
  });

  describe('release', () => {
    it('devuelve al libre lo pendiente', async () => {
      const pedido = await newPedido();
      const rec = await asigRepo.assign({
        pedidoId: pedido.id,
        pedidoLineaId: pedido.lineas[0]!.id,
        sku: 'SKU-DEMO-001',
        qty: 10,
        byUserId: 'admin-1',
        isAdmin: true,
      });
      await asigRepo.release(rec.id, { isAdmin: true });
      expect(await stockRepo.getDisponible('SKU-DEMO-001')).toBe(50);
    });

    it('release idempotente (2a llamada no rompe)', async () => {
      const pedido = await newPedido();
      const rec = await asigRepo.assign({
        pedidoId: pedido.id,
        pedidoLineaId: pedido.lineas[0]!.id,
        sku: 'SKU-DEMO-001',
        qty: 5,
        byUserId: 'admin-1',
        isAdmin: true,
      });
      await asigRepo.release(rec.id, { isAdmin: true });
      await asigRepo.release(rec.id, { isAdmin: true });
      expect(await stockRepo.getDisponible('SKU-DEMO-001')).toBe(50);
    });

    it('release con asigId inexistente → AsigNotFoundError', async () => {
      await expect(asigRepo.release('does-not-exist', { isAdmin: true })).rejects.toBeInstanceOf(
        AsigNotFoundError,
      );
    });

    it('release sin isAdmin → AsigPermissionError', async () => {
      await expect(asigRepo.release('x', { isAdmin: false })).rejects.toBeInstanceOf(
        AsigPermissionError,
      );
    });
  });

  describe('listByPedido', () => {
    it('devuelve solo del pedido pedido', async () => {
      const p1 = await newPedido(3);
      const p2 = await newPedido(5);
      await asigRepo.assign({
        pedidoId: p1.id,
        pedidoLineaId: p1.lineas[0]!.id,
        sku: 'SKU-DEMO-001',
        qty: 3,
        byUserId: 'admin-1',
        isAdmin: true,
      });
      await asigRepo.assign({
        pedidoId: p2.id,
        pedidoLineaId: p2.lineas[0]!.id,
        sku: 'SKU-DEMO-001',
        qty: 5,
        byUserId: 'admin-1',
        isAdmin: true,
      });
      const l1 = await asigRepo.listByPedido(p1.id);
      expect(l1).toHaveLength(1);
      expect(l1[0]!.qtyAsignada).toBe(3);
    });
  });
});
