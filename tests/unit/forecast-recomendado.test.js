// Forecast: cuenta del recomendado y columnas de la tabla, con datos inventados.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COLUMNAS, calcularCompra } from '../../src/pure/forecast-recomendado.js';

const base = {
  stock: 10,
  transito: 5,
  forecast: 100,
  backorder: 20,
  ventaMensual: 50,
  planDemanda: 0,
  moq: 100,
};

describe('calcularCompra', () => {
  it('con más venta que plan usa 7 meses de venta', () => {
    // 350 + 20 - 10 - 5 - 100 = 255, redondeado al MOQ de 100.
    expect(calcularCompra(base)).toBe(300);
    expect(calcularCompra({ ...base, planDemanda: 349 })).toBe(300);
  });
  it('con más plan que venta usa el plan', () => {
    expect(calcularCompra({ ...base, planDemanda: 500 })).toBe(500);
  });
  it('sin MOQ no redondea, y si alcanza no recomienda nada', () => {
    expect(calcularCompra({ ...base, moq: 0 })).toBe(255);
    expect(calcularCompra({ ...base, stock: 1000 })).toBe(0);
  });
  it('si el plan no se pudo leer calcula con la venta', () => {
    expect(calcularCompra({ ...base, planDemanda: null })).toBe(300);
  });
});

it('las columnas y su orden son los pedidos', () => {
  expect(COLUMNAS.map((c) => c.titulo)).toEqual([
    'Fam',
    'SKU',
    'Descripción',
    'MOQ',
    'Stock',
    'Tránsito',
    'Backorder',
    'Vta/mes',
    'Forecast',
    'Plan de demanda',
    'Recomendado',
  ]);
});

it('la pantalla ya no usa el multiplicador', () => {
  for (const f of ['src/domains/forecast.js', 'src/main.js', 'build.js']) {
    expect(readFileSync(f, 'utf8')).not.toMatch(/multiplier|multiplicador|demandaEsperada/i);
  }
});
