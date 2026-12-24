// @ts-check
import { describe, expect, it } from 'vitest';
import {
  lookupWarehouseBreakdown,
  normalizeWarehouseBreakdown,
} from '../../src/pure/warehouse-breakdown-normalize.js';

describe('warehouseBreakdown SKU normalization', () => {
  it('normalizes SKU casing without changing warehouse quantities', () => {
    const normalized = normalizeWarehouseBreakdown({
      'GLF-26Blue': { 11: 200, 12: 5 },
      'SYN-TEST': { 11: '3' },
    });
    expect(normalized).toEqual({
      'GLF-26BLUE': { 11: 200, 12: 5 },
      'SYN-TEST': { 11: 3 },
    });
  });

  it('finds physical stock when the caller uses another SKU casing', () => {
    expect(lookupWarehouseBreakdown({ 'GLF-26Blue': { 11: 200 } }, 'glf-26blue')).toEqual({
      11: 200,
    });
  });

  it('does not sum duplicate casing variants', () => {
    expect(
      normalizeWarehouseBreakdown({
        'GLF-26Blue': { 11: 200 },
        'glf-26blue': { 11: 999 },
      })
    ).toEqual({ 'GLF-26BLUE': { 11: 200 } });
  });
});
