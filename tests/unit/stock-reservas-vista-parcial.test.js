// @ts-check
/**
 * El rol vendedor solo carga los pedidos de sus clientes. "Libre" tiene que
 * descontar igual las reservas de otros vendedores, usando los totales por SKU
 * que calcula el servidor. Datos ficticios.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildAgregadosDeps,
  isVistaParcial,
  reservasDesactualizadas,
} from '../../src/pure/stock-agregados-deps.js';
import { getStockBreakdown } from '../../src/pure/stock-breakdown.js';
import {
  getStockDesglose,
  getStockPorCliente,
  getStockPorClienteMemo,
  getStockRealmenteDisponible,
  getStockUtilizableParaClienteExAsig,
} from '../../src/pure/stock-realmente-disponible.js';
import { computeHasExceed } from '../../src/pure/waitlist-has-exceed.js';

const NOW = Date.parse('2026-01-15T15:00:00Z');
const ayer = new Date(NOW - 86_400_000).toISOString();
const pedido = (id, cc, qty, extra = {}) => ({
  _fsId: id,
  closedAt: null,
  stage: 'confirmed',
  confirmedAt: ayer,
  clientCardCode: cc,
  clientName: cc,
  lines: [{ code: 'SKU-X', state: 'confirmed', qtyOpen: qty, ...extra }],
});
const propio = pedido('p1', 'C1', 2);
const ajeno = pedido('p2', 'C2', 40);

const deps = (pedidos, agg) => ({
  getStockFisico: () => 55,
  pedidos,
  ...(agg || {}),
});
const agg = (conf, asig = 0) =>
  buildAgregadosDeps({
    vistaParcial: true,
    active: true,
    asignadasBySku: { 'SKU-X': asig },
    confirmadasBySku: { 'SKU-X': conf },
  });

describe('Libre con vista parcial de pedidos', () => {
  const opts = { now: NOW };
  const vendedor = deps([propio], agg(42));
  const completo = deps([propio, ajeno]);

  it('coincide con lo que ve quien carga todos los pedidos', () => {
    expect(getStockRealmenteDisponible('SKU-X', vendedor, opts)).toBe(13);
    expect(getStockRealmenteDisponible('SKU-X', completo, opts)).toBe(13);
    expect(getStockDesglose('SKU-X', vendedor, opts).comprometido).toBe(42);
    const a = getStockPorCliente('SKU-X', 'C1', vendedor, opts);
    const b = getStockPorCliente('SKU-X', 'C1', completo, opts);
    expect(a).toEqual(b);
    expect(a.reservadasPorCliente).toBe(2);
    expect(a.reservadasPorOtros).toBe(40);
    expect(getStockUtilizableParaClienteExAsig('SKU-X', 'C1', vendedor, opts)).toBe(
      getStockUtilizableParaClienteExAsig('SKU-X', 'C1', completo, opts)
    );
  });

  it('no cuenta dos veces las reservas de otro cliente del mismo vendedor', () => {
    const r = getStockPorCliente('SKU-X', 'C9', vendedor, opts);
    expect(r.reservadasPorCliente).toBe(0);
    expect(r.reservadasPorOtros).toBe(42);
  });

  it('descuenta un pedido propio recién confirmado que el total aún no incluye', () => {
    const d = deps([propio, pedido('p3', 'C1', 5)], agg(2));
    expect(getStockBreakdown('SKU-X', d, opts).reservadasTotal).toBe(7);
    expect(getStockRealmenteDisponible('SKU-X', d, opts)).toBe(48);
  });

  it('las líneas propias en tránsito no tapan reservas ajenas de depósito', () => {
    const d = deps([pedido('p4', 'C1', 10, { enTransito: true })], agg(40));
    expect(getStockPorCliente('SKU-X', 'C1', d, opts).reservadasPorOtros).toBe(40);
  });

  it('el memo se renueva cuando cambian los totales del servidor', () => {
    const pedidos = [pedido('p5', 'C1', 2)];
    const t = { now: NOW };
    expect(getStockPorClienteMemo('SKU-X', 'C1', deps(pedidos, agg(2)), t).reservadasPorOtros).toBe(
      0
    );
    expect(
      getStockPorClienteMemo('SKU-X', 'C1', deps(pedidos, agg(42)), t).reservadasPorOtros
    ).toBe(40);
  });

  it('el aviso de excedente ve las reservas ajenas', () => {
    const w = { clientCardCode: 'C1', items: [{ code: 'SKU-X', qty: 20 }] };
    expect(computeHasExceed(w, vendedor, opts).hasExceed).toBe(true);
  });
});

describe('buildAgregadosDeps', () => {
  const maps = { asignadasBySku: {}, confirmadasBySku: { 'SKU-X': 40 } };

  it('con vista parcial usa el último total conocido aunque esté vencido', () => {
    const d = buildAgregadosDeps({ vistaParcial: true, active: false, ...maps });
    expect(d.snapshotAgregados).toBe(true);
    expect(d.getConfirmadaBySku(' sku-x ')).toBe(40);
  });

  it('con vista completa vencida sigue con los pedidos en vivo', () => {
    expect(
      buildAgregadosDeps({ vistaParcial: false, active: false, ...maps }).snapshotAgregados
    ).toBe(false);
  });

  it('sin totales cargados no los activa', () => {
    expect(buildAgregadosDeps({ vistaParcial: true, active: false }).snapshotAgregados).toBe(false);
  });

  it('solo el rol vendedor tiene vista parcial', () => {
    expect(isVistaParcial('vendedor')).toBe(true);
    for (const r of ['admin', 'gerente', 'interno', 'viewer', null])
      expect(isVistaParcial(r)).toBe(false);
  });
});

describe('reservasDesactualizadas', () => {
  const base = { vistaParcial: true, active: true, updatedAtMs: NOW - 60_000, nowMs: NOW };
  it('avisa solo a quien depende del total, y solo si venció o falta', () => {
    expect(reservasDesactualizadas(base)).toBe(false);
    expect(reservasDesactualizadas({ ...base, updatedAtMs: NOW - 16 * 60_000 })).toBe(true);
    expect(reservasDesactualizadas({ ...base, active: false })).toBe(true);
    expect(reservasDesactualizadas({ ...base, updatedAtMs: null })).toBe(true);
    expect(reservasDesactualizadas({ ...base, vistaParcial: false, active: false })).toBe(false);
  });
});

describe('index.html pasa los totales en cada cuenta de stock libre', () => {
  const html = readFileSync(resolve(__dirname, '../../index.html'), 'utf8');
  it.each([
    'window.getStockRealmenteDisponible = ',
    'window.getStockDesglose = ',
    'window.getStockPorCliente = ',
    'window.getStockUtilizableParaClienteExAsig = ',
    'window._buildClientStockForPayload = ',
    'const _hasExceedDeps = ',
  ])('%s', (inicio) => {
    const i = html.indexOf(inicio);
    expect(i).toBeGreaterThan(0);
    const fin = html.indexOf(inicio.startsWith('const') ? '\n  };' : '\n};', i);
    expect(html.slice(i, fin)).toContain('..._stockAgregadosDepsVistaParcial()');
  });
});
