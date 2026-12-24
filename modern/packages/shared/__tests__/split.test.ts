import { describe, it, expect } from 'vitest';
import { splitPedidoLine } from '../src/split.js';

/**
 * Tests exhaustivos de splitPedidoLine. Cubre la lógica central de I2/I8.
 */

describe('splitPedidoLine', () => {
  const baseLine = { sku: 'SKU-X', cantidad: 10, precioUnitario: 100 };

  describe('sin getDisp (disp asumida 0)', () => {
    it('produce 1 línea backorder', () => {
      const r = splitPedidoLine(baseLine);
      expect(r).toHaveLength(1);
      expect(r[0]!.estado).toBe('backorder');
      expect(r[0]!.cantidad).toBe(10);
    });
  });

  describe('disp = 0', () => {
    it('1 línea backorder con qty completa', () => {
      const r = splitPedidoLine(baseLine, () => 0);
      expect(r).toHaveLength(1);
      expect(r[0]!.estado).toBe('backorder');
    });
  });

  describe('disp = qty', () => {
    it('1 línea confirmed', () => {
      const r = splitPedidoLine(baseLine, () => 10);
      expect(r).toHaveLength(1);
      expect(r[0]!.estado).toBe('confirmed');
    });
  });

  describe('disp > qty', () => {
    it('1 línea confirmed (no genera BO)', () => {
      const r = splitPedidoLine(baseLine, () => 1000);
      expect(r).toHaveLength(1);
      expect(r[0]!.estado).toBe('confirmed');
      expect(r[0]!.cantidad).toBe(10);
    });
  });

  describe('0 < disp < qty', () => {
    it('split 2 líneas', () => {
      const r = splitPedidoLine(baseLine, () => 3);
      expect(r).toHaveLength(2);
    });

    it('confirmed = disp, backorder = qty - disp', () => {
      const r = splitPedidoLine(baseLine, () => 4);
      const c = r.find((l) => l.estado === 'confirmed');
      const b = r.find((l) => l.estado === 'backorder');
      expect(c?.cantidad).toBe(4);
      expect(b?.cantidad).toBe(6);
    });

    it('ambas líneas preservan precioUnitario', () => {
      const r = splitPedidoLine({ sku: 'X', cantidad: 10, precioUnitario: 555 }, () => 3);
      r.forEach((l) => expect(l.precioUnitario).toBe(555));
    });

    it('ambas líneas preservan sku', () => {
      const r = splitPedidoLine({ sku: 'SKU-A', cantidad: 10, precioUnitario: 1 }, () => 5);
      r.forEach((l) => expect(l.sku).toBe('SKU-A'));
    });

    it('qtyOpen = cantidad en ambas', () => {
      const r = splitPedidoLine({ sku: 'X', cantidad: 10, precioUnitario: 1 }, () => 4);
      r.forEach((l) => expect(l.qtyOpen).toBe(l.cantidad));
    });
  });

  describe('edge cases', () => {
    it('qty = 0 → sin líneas', () => {
      const r = splitPedidoLine({ sku: 'X', cantidad: 0, precioUnitario: 1 });
      expect(r).toEqual([]);
    });

    it('qty negativa → sin líneas (defensive floor)', () => {
      const r = splitPedidoLine({ sku: 'X', cantidad: -5, precioUnitario: 1 });
      expect(r).toEqual([]);
    });

    it('disp negativa → trata como 0', () => {
      const r = splitPedidoLine({ sku: 'X', cantidad: 10, precioUnitario: 1 }, () => -5);
      expect(r).toHaveLength(1);
      expect(r[0]!.estado).toBe('backorder');
    });

    it('cantidad decimal se trunca con floor', () => {
      const r = splitPedidoLine({ sku: 'X', cantidad: 10.9, precioUnitario: 1 }, () => 5);
      const confirmed = r.find((l) => l.estado === 'confirmed');
      const bo = r.find((l) => l.estado === 'backorder');
      expect(confirmed?.cantidad).toBe(5);
      expect(bo?.cantidad).toBe(5); // floor(10.9)-5 = 10-5 = 5
    });
  });

  describe('origen', () => {
    it('siempre origen=app en el resultado', () => {
      const r1 = splitPedidoLine({ sku: 'X', cantidad: 1, precioUnitario: 1 }, () => 1);
      const r2 = splitPedidoLine({ sku: 'X', cantidad: 10, precioUnitario: 1 }, () => 3);
      [...r1, ...r2].forEach((l) => expect(l.origen).toBe('app'));
    });
  });
});
