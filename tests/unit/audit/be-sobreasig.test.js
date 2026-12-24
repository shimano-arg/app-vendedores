// Análisis puro de BE_detect_sobreasig_daily.cjs. Clientes y códigos inventados.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { lineReservesStockFisico } from '../../../functions/core/collect-asignadas-confirmadas-from-pedidos.js';

const require = createRequire(import.meta.url);
const {
  agruparOfertas,
  analizar,
  renderHtml,
  resumenPublico,
  stockDep11,
} = require('../../../scripts/audit/BE_detect_sobreasig_daily.cjs');

const NOW = Date.parse('2026-12-15T12:00:00Z');
const conf = (code, qtyOpen) => ({ code, state: 'confirmed', qtyOpen });
const asig = (code, qtyOpen, extra = {}) => ({
  code,
  state: 'ASIG',
  qtyOpen,
  asigAt: '2026-12-14T12:00:00Z',
  ...extra,
});
const pedido = (lines, transferidoSAP = {}, extra = {}) => ({
  clientName: 'CLIENTE UNO',
  orderNumber: 10,
  lines,
  transferidoSAP,
  ...extra,
});
const fila = (sku, pedidas, abiertas, pasadas, extra = {}) => ({
  doc_entry: 100,
  doc_num: 9000,
  cancelled: 'tNO',
  actualizada: '2026-12-14',
  sku,
  pedidas,
  abiertas,
  pasadas,
  ...extra,
});
const correr = (stock, pedidos, filas = null) =>
  analizar({
    stock: stockDep11(Object.fromEntries(Object.entries(stock).map(([k, v]) => [k, { 11: v }]))),
    pedidos,
    ofertas: filas && agruparOfertas(filas),
    asigReserva: (l, p) => lineReservesStockFisico(l, p, NOW),
    cerradasDesde: '2026-12-08',
  });

describe('riesgo por producto', () => {
  it('no descuenta de nuevo las órdenes de SAP: el stock ya viene neto', () => {
    const r = correr({ A1: 24 }, [
      pedido([conf('A1', 45)], { docEntry: 1, orderDocEntry: 5 }),
      pedido([conf('A1', 4)], { docEntry: 2 }),
    ]);
    expect(r.riesgo).toEqual([]);
  });

  it('encuentra el stock aunque SAP tenga el código con minúsculas', () => {
    expect(correr({ 'Zz-26Blue': 150 }, [pedido([conf('ZZ-26BLUE', 8)])]).riesgo).toEqual([]);
  });

  it('usa solo el depósito 11', () => {
    expect(stockDep11({ A1: { 11: 2, 12: 30, 22: 1 }, B1: { 12: 5 } })).toEqual(
      new Map([
        ['A1', 2],
        ['B1', 0],
      ])
    );
  });

  it('suma asignadas y ofertas abiertas una sola vez', () => {
    const r = correr({ A1: 1 }, [pedido([asig('A1', 3), conf('A1', 2)])]);
    expect(r.riesgo).toMatchObject([{ sku: 'A1', stock: 1, asig: 3, oferta: 2, faltan: 4 }]);
  });

  it('muestra los clientes de las asignadas', () => {
    const r = correr({}, [pedido([asig('A1', 3)])]);
    expect(r.riesgo[0].clientes).toEqual([
      { cliente: 'CLIENTE UNO', orden: 10, oferta: null, tipo: 'asignada', qty: 3 },
    ]);
  });

  it('no cuenta asignadas en tránsito ni vencidas, pero las informa', () => {
    const r = correr({}, [
      pedido([
        asig('A1', 3, { enTransito: true }),
        asig('B1', 2, { asigAt: '2026-12-01T12:00:00Z' }),
      ]),
    ]);
    expect(r.riesgo).toEqual([]);
    expect(r.asigFuera).toMatchObject([
      { sku: 'A1', qty: 3, motivo: 'en tránsito' },
      { sku: 'B1', qty: 2, motivo: 'reserva vencida' },
    ]);
  });
});

describe('cruce con las ofertas de SAP', () => {
  it('una oferta cerrada no es riesgo, aunque la app la siga viendo abierta', () => {
    const r = correr({}, [pedido([conf('A1', 6)], { docEntry: 100 })], [fila('A1', 6, 0, 6)]);
    expect(r.riesgo).toEqual([]);
    expect(r.incompletas).toEqual([]);
    expect(r.atrasadasEnApp).toBe(6);
  });

  it('cuenta lo que sigue abierto en la oferta aunque ya haya una orden', () => {
    const r = correr(
      {},
      [pedido([conf('A1', 5)], { docEntry: 100, orderDocEntry: 7 })],
      [fila('A1', 5, 2, 3)]
    );
    expect(r.riesgo).toMatchObject([{ sku: 'A1', oferta: 2, faltan: 2 }]);
  });

  it('avisa cuando la oferta se cerró con unidades afuera', () => {
    const r = correr(
      {},
      [pedido([conf('A1', 10)], { docEntry: 100, orderDocEntry: 7 })],
      [fila('A1', 10, 0, 4), fila('B1', 3, 0, 3)]
    );
    expect(r.riesgo).toEqual([]);
    expect(r.incompletas).toEqual([
      {
        cliente: 'CLIENTE UNO',
        orden: 10,
        oferta: 9000,
        cancelada: false,
        pedidas: 13,
        afuera: 6,
        lineas: [{ sku: 'A1', qty: 6 }],
      },
    ]);
  });

  it('las cerradas hace más de 7 días van solo como total', () => {
    const p = [pedido([conf('A1', 10)], { docEntry: 100, orderDocEntry: 7 })];
    const vieja = correr({}, p, [fila('A1', 10, 0, 4, { actualizada: '2026-12-07' })]);
    expect(vieja.incompletas).toEqual([]);
    expect(vieja.incompletasViejas).toEqual({ ofertas: 1, unidades: 6 });
    const justo = correr({}, p, [fila('A1', 10, 0, 4, { actualizada: '2026-12-08' })]);
    expect(justo.incompletas).toHaveLength(1);
    expect(justo.incompletasViejas).toEqual({ ofertas: 0, unidades: 0 });
  });

  it('una línea abierta todavía no quedó afuera', () => {
    const r = correr(
      { A1: 9 },
      [pedido([conf('A1', 5)], { docEntry: 100 })],
      [fila('A1', 5, 5, 0)]
    );
    expect(r.incompletas).toEqual([]);
  });

  it('oferta o producto que SAP no muestra: se cuenta con el dato de la app', () => {
    const r = correr(
      {},
      [pedido([conf('A1', 2)], { docEntry: 999 }), pedido([conf('B1', 1)], { docEntry: 100 })],
      [fila('A1', 1, 0, 1)]
    );
    expect(r.riesgo.map((x) => [x.sku, x.faltan])).toEqual([
      ['A1', 2],
      ['B1', 1],
    ]);
  });
});

describe('el repositorio es público', () => {
  const r = correr(
    {},
    [pedido([asig('A1', 3), conf('B1', 10)], { docEntry: 100 })],
    [fila('B1', 10, 0, 4)]
  );

  it('el resumen para el registro no lleva clientes, productos ni documentos', () => {
    const t = resumenPublico(r);
    expect(t).not.toMatch(/CLIENTE|A1|B1|9000/);
    expect(t).toContain('3');
  });

  it('el mail sí lleva el detalle, escapado', () => {
    const html = renderHtml(
      { ...r, sapLeido: false, incompletas: [{ ...r.incompletas[0], cliente: 'A & <B>' }] },
      { stockAt: 'x', ofertasAt: null }
    );
    expect(html).toContain('CLIENTE UNO');
    expect(html).toContain('A &amp; &lt;B&gt;');
    expect(html).toContain('No se pudieron leer las ofertas de SAP');
  });

  it.each(['audit-sobreasig-daily', 'reconstruir-cierre-nov2026', 'export-skus-sin-precio'])(
    '%s no sube archivos a GitHub',
    (nombre) => {
      const yml = readFileSync(`.github/workflows/${nombre}.yml`, 'utf8');
      expect(yml).not.toContain('upload-artifact');
    }
  );
});

// 2026-12-22: totales para el Panel de Control (sin clientes ni productos).
describe('hallazgosPanel', () => {
  const { hallazgosPanel } = require('../../../scripts/audit/BE_detect_sobreasig_daily.cjs');
  const r = {
    riesgo: [{ faltan: 30 }, { faltan: 8 }],
    incompletas: [{ afuera: 200 }, { afuera: 32 }, { afuera: 0 }],
    sapLeido: true,
  };
  it('cuenta productos y ofertas, con texto corto', () => {
    expect(hallazgosPanel(r, '2026-12-22T11:00:00.000Z')).toEqual({
      at: '2026-12-22T11:00:00.000Z',
      total: 5,
      productos: 2,
      unidadesFaltan: 38,
      ofertasIncompletas: 3,
      sapLeido: true,
      texto:
        '2 productos con más prometido que stock (38 u.) · 3 ofertas cerradas con unidades afuera',
    });
  });
  it('si no pudo leer SAP lo dice y cuenta como hallazgo', () => {
    const h = hallazgosPanel({ riesgo: [], incompletas: [], sapLeido: false }, 'x');
    expect(h.total).toBe(1);
    expect(h.texto).toBe('No se pudieron leer las ofertas de SAP');
  });
  it('sin novedades: total 0', () => {
    expect(hallazgosPanel({ riesgo: [], incompletas: [], sapLeido: true }, 'x')).toMatchObject({
      total: 0,
      texto: 'Sin novedades',
    });
  });
});
