// Forecast: mes a pedir, cuenta del recomendado y columnas. Datos inventados.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  COLUMNAS,
  esDescontinuado,
  mesAPedir,
  mesesEntre,
  nombreMes,
  recomendarMes,
} from '../../src/pure/forecast-recomendado.js';

describe('mesAPedir', () => {
  const plan = (/** @type {Record<string, number>[]} */ ...filas) => ({
    rows: filas.map((months) => ({ months })),
  });
  it('es el que sigue al último mes cargado', () => {
    expect(mesAPedir([plan({ '2027-05': 1 }, { '2027-06': 2 })], '2026-12')).toBe('2027-07');
    expect(mesAPedir([plan({ '2027-12': 3 })], '2026-12')).toBe('2028-01');
  });
  it('si un archivo va más atrasado, es el mes que le falta a ese', () => {
    const rods = plan({ '2027-06': 1 });
    const reels = plan({ '2027-06': 1 }, { '2027-07': 1 });
    expect(mesAPedir([rods, reels], '2026-12')).toBe('2027-07');
    expect(mesAPedir([null, reels], '2026-12')).toBe('2027-08');
  });
  it('los meses en 0 no cuentan, y nunca es un mes pasado', () => {
    expect(mesAPedir([plan({ '2027-02': 1, '2027-09': 0 })], '2026-12')).toBe('2027-03');
    expect(mesAPedir([plan({ '2026-03': 1 })], '2026-12')).toBe('2027-01');
    expect(mesAPedir([plan({})], '2026-12')).toBe('2027-01');
  });
});

it('meses en castellano y cantidad de meses', () => {
  expect(nombreMes('2027-07')).toBe('julio 2027');
  expect(mesesEntre('2026-12', '2027-02')).toEqual(['2027-01', '2027-02']);
});

describe('recomendarMes', () => {
  const base = {
    stock: 0,
    transito: 0,
    backorder: 0,
    ventaMensual: 50,
    forecast: {},
    plan: {},
    moq: 0,
    actual: '2026-12',
    objetivo: '2027-03',
  };
  it('sin nada en stock pide un solo mes, no los atrasados', () => {
    expect(recomendarMes(base)).toBe(50);
    expect(recomendarMes({ ...base, moq: 40 })).toBe(80);
  });
  it('descuenta lo que sobra después de vender los meses anteriores', () => {
    // 120 - 50 (enero) - 50 (febrero) = 20 para marzo.
    expect(recomendarMes({ ...base, stock: 100, transito: 20 })).toBe(30);
    expect(recomendarMes({ ...base, stock: 500 })).toBe(0);
  });
  it('cuenta lo ya pedido en el mes que llega, incluido el que se recomienda', () => {
    expect(recomendarMes({ ...base, forecast: { '2027-02': 70 } })).toBe(30);
    expect(recomendarMes({ ...base, forecast: { '2027-03': 45 } })).toBe(5);
    expect(recomendarMes({ ...base, forecast: { '2027-04': 999 } })).toBe(50);
  });
  it('el backorder se entrega primero', () => {
    expect(recomendarMes({ ...base, stock: 120, backorder: 20 })).toBe(50);
  });
  it('cada mes usa la mayor entre la venta y lo que piden los vendedores', () => {
    expect(recomendarMes({ ...base, plan: { '2027-03': 90 } })).toBe(90);
    expect(recomendarMes({ ...base, stock: 130, plan: { '2027-01': 80, '2027-03': 10 } })).toBe(50);
    expect(recomendarMes({ ...base, plan: null })).toBe(50);
  });
});

it('reconoce los descontinuados del Excel', () => {
  for (const x of ['DISC 27 1H', 'Disc 2H 26', 'Discontinued'])
    expect(esDescontinuado(x)).toBe(true);
  for (const x of ['', 'NEW 27 1H', undefined]) expect(esDescontinuado(x)).toBe(false);
});

it('las columnas y su orden', () => {
  expect(COLUMNAS.map((c) => c.titulo)).toEqual([
    'Fam',
    'SKU',
    'Descripción',
    'Disc',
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

it('ya no están los botones que se pidió sacar', () => {
  const src = readFileSync('src/domains/forecast.js', 'utf8');
  expect(src).not.toMatch(/Próximas descontinuaciones|SKUs con reco<|openDiscontinuedModal/);
  expect(src).not.toMatch(/multiplier|multiplicador|demandaEsperada/i);
});
