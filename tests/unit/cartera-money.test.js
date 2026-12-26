import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fmtMoney } from '../../src/shared/cartera/importes';

describe('importes de la pantalla Cartera', () => {
  it('saldo a favor: signo adelante, entero y con puntos de miles', () => {
    expect(fmtMoney(-399300)).toBe('-$399.300');
    expect(fmtMoney(-950)).toBe('-$950');
    expect(fmtMoney(-1234567.4)).toBe('-$1.234.567');
  });

  it('sin saldo muestra un guion, también si solo quedan centavos a favor', () => {
    for (const n of [0, null, undefined, -0.3]) expect(fmtMoney(n)).toBe('-');
  });

  it('los importes positivos siguen abreviados como antes', () => {
    expect(fmtMoney(999)).toBe('$ 999');
    expect(fmtMoney(399300)).toBe('$ 399k');
    expect(fmtMoney(5933629)).toBe('$ 5.9M');
  });

  it('la pantalla usa este formato', () => {
    const src = readFileSync(resolve(__dirname, '../../src/domains/cartera-vendor.js'), 'utf8');
    expect(src).toContain("import { fmtMoney } from '../shared/cartera/importes';");
    expect(src).not.toMatch(/function fmtMoney/);
  });
});
