import { describe, it, expect, beforeEach } from 'vitest';
import { createStockRepository } from '../src/repositories/stock.repository.js';
import {
  createPedidosTxRepository,
  PedidoNotFoundError,
  PedidoAccessDeniedError,
  PedidoInvalidStateError,
} from '../src/repositories/pedidos-tx.repository.js';
import { createBackorderRepository } from '../src/repositories/backorder.repository.js';

describe('PedidosTxRepository (fixture mode)', () => {
  let stockRepo: ReturnType<typeof createStockRepository>;
  let repo: ReturnType<typeof createPedidosTxRepository>;
  let backorderRepo: ReturnType<typeof createBackorderRepository>;

  beforeEach(() => {
    stockRepo = createStockRepository();
    stockRepo._fixtureReset();
    backorderRepo = createBackorderRepository();
    backorderRepo._fixtureReset();
    repo = createPedidosTxRepository({ stockRepo, backorderRepo });
    repo._fixtureReset();
  });

  describe('create', () => {
    it('crea con estado pending y líneas en pending', async () => {
      const pedido = await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [
          { sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 },
          { sku: 'SKU-DEMO-002', cantidad: 3, precioUnitario: 200 },
        ],
      });
      expect(pedido.state).toBe('pending');
      expect(pedido.lineas).toHaveLength(2);
      pedido.lineas.forEach((l) => expect(l.estado).toBe('pending'));
      expect(pedido.orderNumber).toBeNull();
    });

    it('syncBatchId guarda idempotencia', async () => {
      const batch = 'batch-abc';
      const p1 = await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
        syncBatchId: batch,
      });
      const p2 = await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-002', cantidad: 2, precioUnitario: 2 }],
        syncBatchId: batch,
      });
      expect(p2.id).toBe(p1.id);
    });

    it('source default = app', async () => {
      const p = await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
      });
      expect(p.source).toBe('app');
    });

    it('acepta source custom (waitlist)', async () => {
      const p = await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
        source: 'waitlist',
      });
      expect(p.source).toBe('waitlist');
    });
  });

  describe('confirm', () => {
    it('setea confirmed_at + orderNumber', async () => {
      const p = await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 5, precioUnitario: 100 }],
      });
      const c = await repo.confirm(p.id, { byVendorKey: 'vendedor-1', isAdmin: false });
      expect(c.state).toBe('confirmed');
      expect(c.confirmedAt).toBeTypeOf('string');
      expect(c.orderNumber).toBeTypeOf('number');
      expect(c.orderNumber).toBeGreaterThanOrEqual(100000);
    });

    it('splits línea cuando disp < qty', async () => {
      const p = await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-002', cantidad: 15, precioUnitario: 200 }],
      });
      const c = await repo.confirm(p.id, { byVendorKey: 'vendedor-1', isAdmin: false });
      expect(c.lineas).toHaveLength(2);
      const confirmedLine = c.lineas.find((l) => l.estado === 'confirmed')!;
      const boLine = c.lineas.find((l) => l.estado === 'backorder')!;
      expect(confirmedLine.cantidad).toBe(10);
      expect(boLine.cantidad).toBe(5);
      expect(boLine.parentLineId).toBe(confirmedLine.id);
    });

    it('PedidoNotFoundError si id inválido', async () => {
      await expect(
        repo.confirm('nope', { byVendorKey: 'vendedor-1', isAdmin: false }),
      ).rejects.toBeInstanceOf(PedidoNotFoundError);
    });

    it('PedidoAccessDeniedError otro vendedor', async () => {
      const p = await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
      });
      await expect(
        repo.confirm(p.id, { byVendorKey: 'vendedor-2', isAdmin: false }),
      ).rejects.toBeInstanceOf(PedidoAccessDeniedError);
    });

    it('PedidoInvalidStateError al reconfirmar un cancelled', async () => {
      const p = await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
      });
      await repo.cancel(p.id, { byVendorKey: 'vendedor-1', isAdmin: false });
      await expect(
        repo.confirm(p.id, { byVendorKey: 'vendedor-1', isAdmin: false }),
      ).rejects.toBeInstanceOf(PedidoInvalidStateError);
    });
  });

  describe('cancel', () => {
    it('libera reservas de confirmed lines', async () => {
      const before = await stockRepo.getDisponible('SKU-DEMO-001');
      const p = await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 10, precioUnitario: 1 }],
      });
      await repo.confirm(p.id, { byVendorKey: 'vendedor-1', isAdmin: false });
      await repo.cancel(p.id, { byVendorKey: 'vendedor-1', isAdmin: false });
      const after = await stockRepo.getDisponible('SKU-DEMO-001');
      expect(after).toBe(before);
    });

    it('marca líneas como cancelled', async () => {
      const p = await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 3, precioUnitario: 1 }],
      });
      const cancelled = await repo.cancel(p.id, { byVendorKey: 'vendedor-1', isAdmin: false });
      expect(cancelled.state).toBe('cancelled');
      cancelled.lineas.forEach((l) => expect(l.estado).toBe('cancelled'));
    });

    it('vendedor ajeno no puede cancelar', async () => {
      const p = await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
      });
      await expect(
        repo.cancel(p.id, { byVendorKey: 'vendedor-2', isAdmin: false }),
      ).rejects.toBeInstanceOf(PedidoAccessDeniedError);
    });
  });

  describe('listByVendor', () => {
    it('filtra por vendedor', async () => {
      await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
      });
      await repo.create({
        vendedorId: 'vendedor-2',
        clienteId: 'cliente-b',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 1 }],
      });
      const list = await repo.listByVendor('vendedor-1', false);
      expect(list).toHaveLength(1);
      expect(list[0]!.vendedorId).toBe('vendedor-1');
    });

    it('vendedorKey=null y no admin → []', async () => {
      await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
      });
      expect(await repo.listByVendor(null, false)).toEqual([]);
    });

    it('vendedorKey=null y admin → todos', async () => {
      await repo.create({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-a',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
      });
      await repo.create({
        vendedorId: 'vendedor-2',
        clienteId: 'cliente-b',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 1, precioUnitario: 1 }],
      });
      const list = await repo.listByVendor(null, true);
      expect(list.length).toBeGreaterThanOrEqual(2);
    });
  });
});
