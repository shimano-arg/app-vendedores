import { describe, it, expect } from 'vitest';
import {
  computeStockBreakdown,
  validateBreakdownInvariants,
  type StockLevels,
} from '../../src/rules/stock-dep-breakdown';

/**
 * R19 Frente B §8.g — Dep 11/12 breakdown correcto (Pablo transito 6-7d).
 */

function lvl(libre: number, reservado = 0, libreTransito = 0): StockLevels {
  return { libre, reservado, libreTransito };
}

describe('stock-dep-breakdown rule (R19 §8.g)', () => {
  it('for-sale: solo dep 11 libre (no suma transito ni dep 12)', () => {
    const r = computeStockBreakdown('SKU-A', 'for-sale', lvl(5, 0, 3), lvl(100));
    expect(r.total).toBe(5);
    expect(r.components.dep11Free).toBe(5);
    expect(r.components.dep11Transit).toBe(3);
    expect(r.components.dep12Free).toBe(100);
  });

  it('for-reserve: dep 11 libre + transito + dep 12 libre (holgura 6-7d)', () => {
    const r = computeStockBreakdown('SKU-A', 'for-reserve', lvl(5, 0, 3), lvl(10));
    expect(r.total).toBe(18); // 5 + 3 + 10
  });

  it('for-reparto: dep 11 libre + dep 12 libre (Pablo YA retiró del 12)', () => {
    const r = computeStockBreakdown('SKU-A', 'for-reparto', lvl(5, 0, 3), lvl(10));
    expect(r.total).toBe(15); // 5 + 10 (NO suma transito dep 11)
  });

  it('dep11=null trata como 0', () => {
    const r = computeStockBreakdown('SKU-A', 'for-sale', null, lvl(100));
    expect(r.total).toBe(0);
  });

  it('dep12=null trata como 0 (for-reserve degrades a dep 11 only)', () => {
    const r = computeStockBreakdown('SKU-A', 'for-reserve', lvl(5, 0, 3), null);
    expect(r.total).toBe(8);
  });

  it('valores negativos se clampan a 0 (defensivo)', () => {
    const r = computeStockBreakdown('SKU-A', 'for-sale', lvl(-5), lvl(10));
    expect(r.total).toBe(0);
  });

  it('invariantes: for-reserve >= for-sale, for-reserve >= for-reparto', () => {
    const forSale = computeStockBreakdown('SKU-A', 'for-sale', lvl(5, 0, 3), lvl(10));
    const forReserve = computeStockBreakdown('SKU-A', 'for-reserve', lvl(5, 0, 3), lvl(10));
    const forReparto = computeStockBreakdown('SKU-A', 'for-reparto', lvl(5, 0, 3), lvl(10));
    const check = validateBreakdownInvariants(forSale, forReserve, forReparto);
    expect(check.valid).toBe(true);
    expect(check.violations.length).toBe(0);
  });

  it('invariantes: SKU sin stock en ningun dep -> todos 0', () => {
    const forSale = computeStockBreakdown('SKU-GHOST', 'for-sale', null, null);
    const forReserve = computeStockBreakdown('SKU-GHOST', 'for-reserve', null, null);
    const forReparto = computeStockBreakdown('SKU-GHOST', 'for-reparto', null, null);
    expect(forSale.total).toBe(0);
    expect(forReserve.total).toBe(0);
    expect(forReparto.total).toBe(0);
    const check = validateBreakdownInvariants(forSale, forReserve, forReparto);
    expect(check.valid).toBe(true);
  });

  it('solo transito dep 11, sin libre dep 12: for-sale=0, for-reserve=transito', () => {
    const forSale = computeStockBreakdown('SKU-A', 'for-sale', lvl(0, 0, 5), lvl(0));
    const forReserve = computeStockBreakdown('SKU-A', 'for-reserve', lvl(0, 0, 5), lvl(0));
    const forReparto = computeStockBreakdown('SKU-A', 'for-reparto', lvl(0, 0, 5), lvl(0));
    expect(forSale.total).toBe(0);
    expect(forReserve.total).toBe(5);
    expect(forReparto.total).toBe(0); // dep 12 libre = 0.
  });

  it('solo libre dep 12 (feedback Pablo): for-sale=0, for-reparto>0', () => {
    const forSale = computeStockBreakdown('SKU-A', 'for-sale', lvl(0), lvl(20));
    const forReparto = computeStockBreakdown('SKU-A', 'for-reparto', lvl(0), lvl(20));
    expect(forSale.total).toBe(0);
    expect(forReparto.total).toBe(20); // Pablo repartirá desde dep 12.
  });

  it('sku vacio -> throws', () => {
    expect(() => computeStockBreakdown('', 'for-sale', null, null)).toThrow('sku_required');
  });
});
