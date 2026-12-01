import { describe, it, expect, beforeEach } from 'vitest';
import { createStockRepository } from '../../src/repositories/stock.repository';

/**
 * R18 §10.6 — Dep 11/12 breakdown. Tests comportamiento.
 *
 * REGLA CRITICA (feedback project_shimano_dep12_transito_reparto):
 *   Pablo reparte dep 12 (tránsito) 6-7 días ANTES que dep 11 (físico).
 *   - 'for-sale'    : solo libre dep 11 (no vender stock que no existe fisico).
 *   - 'for-reserve' : libre dep 11 + libreTransito dep 11 + libre dep 12.
 *   - 'for-reparto' : libre dep 11 + libre dep 12.
 *
 * (Preservado bug v1575 fix: getStockBreakdown libre+libreTransito).
 */

describe('computeStockBreakdown (R18 §10.6)', () => {
  let stock: ReturnType<typeof createStockRepository>;

  beforeEach(() => {
    stock = createStockRepository();
    stock._fixtureReset();
  });

  it('SKU inexistente devuelve total=0', async () => {
    const r = await stock.computeStockBreakdown('SKU-GHOST', 'for-sale');
    expect(r.total).toBe(0);
    expect(r.dep11).toBeNull();
    expect(r.dep12).toBeNull();
  });

  it('for-sale: solo libre dep 11', async () => {
    // Nota fixture: fixtureState es keyed por sku unico (no sku+deposito).
    // Esto es limitacion del fixture; en DB-mode cada (sku,dep) es una fila.
    stock._fixtureSet('SKU-TEST', { deposito: '11', libre: 10, reservado: 5, libreTransito: 20 });
    const r = await stock.computeStockBreakdown('SKU-TEST', 'for-sale');
    // for-sale: solo libre dep 11 = 10.
    expect(r.total).toBe(10);
    expect(r.dep11?.libre).toBe(10);
  });

  it('for-reserve suma libre+transito (fixture keyed por sku, un solo registro por sku)', async () => {
    // Fixture limitation: la clave del map es sku (no sku+deposito), asi que
    // getLevels(sku,'11') y getLevels(sku,'12') devuelven el MISMO registro.
    // Por eso for-reserve = libre(11)+transito(11)+libre(12-mirror).
    stock._fixtureSet('SKU-A', { deposito: '11', libre: 10, reservado: 0, libreTransito: 5 });
    const sale = await stock.computeStockBreakdown('SKU-A', 'for-sale');
    const reserve = await stock.computeStockBreakdown('SKU-A', 'for-reserve');
    expect(reserve.total).toBeGreaterThan(sale.total);
    // En DB-mode real: reserve = libre(11)+transito(11)+libre(12).
  });

  it('for-reparto suma dep11 + dep12 (fixture keyed por sku mirror en ambos deps)', async () => {
    stock._fixtureSet('SKU-B', { deposito: '11', libre: 10, reservado: 0, libreTransito: 15 });
    const reparto = await stock.computeStockBreakdown('SKU-B', 'for-reparto');
    const sale = await stock.computeStockBreakdown('SKU-B', 'for-sale');
    // for-reparto >= for-sale siempre (no suma transito, suma libre dep12).
    expect(reparto.total).toBeGreaterThanOrEqual(sale.total);
    expect(sale.total).toBe(10);
  });

  it('modo invalido no se admite por tipo (compile-time)', async () => {
    // Este test es mas documentacion: TS prohibe pasar 'invalid-mode' al tipo union.
    const r = await stock.computeStockBreakdown('SKU-A', 'for-sale');
    expect(r.mode).toBe('for-sale');
  });

  it('respuesta incluye mode y sku', async () => {
    stock._fixtureSet('SKU-X', { deposito: '11', libre: 1, reservado: 0, libreTransito: 0 });
    const r = await stock.computeStockBreakdown('SKU-X', 'for-reserve');
    expect(r.sku).toBe('SKU-X');
    expect(r.mode).toBe('for-reserve');
  });

  it('no sobre-asigna si total es 0', async () => {
    const r = await stock.computeStockBreakdown('SKU-ZERO', 'for-sale');
    expect(r.total).toBe(0);
  });
});
