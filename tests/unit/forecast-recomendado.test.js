// Forecast: mes a pedir, cuenta del recomendado y columnas. Datos inventados.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  backorderSinCubrir,
  COLUMNAS,
  esDescontinuado,
  mesAPedir,
  mesesEntre,
  nombreMes,
  promedioVenta,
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

describe('backorder sin cubrir', () => {
  const x = {
    stock: 5,
    transito: 5,
    backorder: 100,
    ventaMensual: 0,
    forecast: { '2026-12': 10, '2027-02': 20, '2027-04': 999 },
    plan: {},
    moq: 0,
    actual: '2026-12',
    objetivo: '2027-03',
  };
  it('es lo que no alcanza con stock, tránsito y lo pedido hasta ese mes', () => {
    expect(backorderSinCubrir(x)).toBe(60);
    expect(backorderSinCubrir({ ...x, backorder: 30 })).toBe(0);
  });
  it('se suma a lo que falta para el mes, una sola vez', () => {
    expect(recomendarMes(x)).toBe(60);
    expect(recomendarMes({ ...x, ventaMensual: 50 })).toBe(110);
    expect(recomendarMes({ ...x, moq: 50 })).toBe(100);
    const proximo = { ...x, stock: 0, transito: 0, forecast: {}, objetivo: '2027-01' };
    expect(recomendarMes({ ...proximo, ventaMensual: 50 })).toBe(150);
  });
});

it('el promedio de venta cuenta los meses sin ventas y no el mes en curso', () => {
  const meses = { '2026-12': { qty: 900 }, '2026-10': { qty: 30 }, '2026-07': { qty: 30 } };
  expect(promedioVenta(meses, '2026-12', 3)).toBe(10);
  expect(promedioVenta(meses, '2026-12', 6)).toBe(10);
  expect(promedioVenta({ '2026-12': { qty: 6 } }, '2027-01', 3)).toBe(2);
  expect(promedioVenta(undefined, '2026-12', 3)).toBe(0);
});

it('Forecast lee el backorder de la app, no el de SAP', () => {
  const src = readFileSync('src/domains/forecast.js', 'utf8');
  expect(src).toContain('backorderBySkuApp');
  expect(src).not.toMatch(/backorderBySku\b/);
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
    'Vta prom 3m',
    'Vta prom 6m',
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
