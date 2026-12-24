// @ts-nocheck
// Cartel "Stock del SKU" para un vendedor: descuenta y muestra las reservas de
// clientes de otros vendedores, que llegan como totales del servidor.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import * as popup from '../../../src/pure/popup-stock-sku-lineas.js';
import * as stockAgregados from '../../../src/pure/stock-agregados-deps.js';
import { getStockBreakdown } from '../../../src/pure/stock-breakdown.js';

const HTML = readFileSync('index.html', 'utf8').replace(/\r\n/g, '\n');
const tramo = (a, b) => {
  const i = HTML.indexOf(a);
  expect(i, a).toBeGreaterThan(-1);
  return HTML.slice(i, HTML.indexOf(b, i));
};
const fuente =
  tramo('function _stockEsVistaParcial(', '// v1391 (CLAUDE.md §39): fuente única') +
  tramo('window.queryStockLive = function', 'window.openStockModal = function');

const hoy = new Date().toISOString();
const reserva = (state, qtyOpen) => ({
  createdAt: hoy,
  confirmedAt: hoy,
  lines: [{ code: 'SKU1', qtyOpen, state, asigAt: hoy }],
});

function cartel({ rol, pedidos, asig = 0, conf = 0, alDia = true }) {
  const alert = vi.fn();
  const window = {
    getStockRealmenteDisponible: () => 0,
    __phase0: { pure: { ...popup, stockAgregados, getStockBreakdown } },
    _stockAgregadosHay: true,
    _stockAgregadosActive: alDia,
    _stockAgregadosUpdatedAtMs: Date.now(),
    _stockAgregadosAsignadasBySku: { SKU1: asig },
    _stockAgregadosConfirmadasBySku: { SKU1: conf },
  };
  const libs = {
    window,
    alert,
    userRole: rol,
    globalPedidos: pedidos,
    STOCK_MAP: { SKU1: true },
    STOCK_QUANTITIES: { SKU1: 20 },
    STOCK_UPDATED_AT: null,
    STOCK_WAREHOUSE_BREAKDOWN: { SKU1: { 11: 20 } },
    STOCK_ASIG_APP: {},
    STOCK_BACKORDER_APP: {},
    isPreLanzamiento: () => false,
    getStockDisponibleVenta: () => 20,
  };
  new Function(...Object.keys(libs), fuente)(...Object.values(libs));
  window.queryStockLive('SKU1');
  return alert.mock.calls[0][0];
}

describe('cartel de stock: reservas de otros vendedores', () => {
  const propios = [reserva('confirmed', 3)];
  const todos = [...propios, reserva('ASIG', 5), reserva('confirmed', 4)];
  const cuenta = 'Cuenta: 20 físico − 5 asignados − 7 confirmados sin facturar = 8';

  it('el vendedor ve la misma cuenta que quien carga todos los pedidos', () => {
    expect(cartel({ rol: 'gerente', pedidos: todos })).toContain(cuenta);
    const texto = cartel({ rol: 'vendedor', pedidos: propios, asig: 5, conf: 7 });
    expect(texto).toContain(cuenta);
    expect(texto).toContain('Pedidos asignados: 5 unidades');
    expect(texto).not.toContain('OJO');
  });

  it('un pedido propio más nuevo que los totales también descuenta', () => {
    expect(cartel({ rol: 'vendedor', pedidos: propios })).toContain(
      '− 3 confirmados sin facturar = 17'
    );
  });

  it('avisa si los totales no están al día, solo al vendedor', () => {
    const datos = { pedidos: propios, asig: 5, conf: 7, alDia: false };
    expect(cartel({ rol: 'vendedor', ...datos })).toContain('OJO: reservas de otros vendedores');
    expect(cartel({ rol: 'gerente', ...datos })).not.toContain('OJO');
  });
});
