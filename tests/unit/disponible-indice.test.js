// Tarjeta "Disponible (Con Stock)" del panel izquierdo: qué importe muestra y
// cuándo lo calcula. Corre el código real del index con datos inventados.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as agregados from '../../src/pure/stock-agregados-deps.js';
import * as indice from '../../src/pure/stock-indice-sku.js';
import * as stock from '../../src/pure/stock-realmente-disponible.js';
import * as resumen from '../../src/pure/waitlist-sidebar-summary.js';

const HTML = readFileSync('index.html', 'utf8').replace(/\r\n/g, '\n');
const tramo = (desde, hasta) => {
  const i = HTML.indexOf(desde);
  const j = HTML.indexOf(hasta, i);
  if (i < 0 || j < 0) throw new Error(`No está en index.html: ${desde} … ${hasta}`);
  return HTML.slice(i, j);
};
const CODIGO = [
  tramo('function _getWaitlistCpstEntries()', 'function _stockReservasDesactualizadas()'),
  tramo('window.getStockRealmenteDisponible = function', 'window.getStockDesglose = function'),
  tramo('window.getStockPorCliente = function', '// v1380 (2026-10-20, fix H1)'),
  tramo('function _stockTotalDeSku(sku){', 'async function parseRevisionExcelFile'),
  tramo('var _slftWlDisponibleList = [];', 'function _renderWaitlistSidebar(){'),
  tramo('function _renderWaitlistDisponibleCard(list){', '// =========='),
].join('\n');

const AHORA = Date.parse('2026-12-20T15:00:00.000Z');
const HORA = 3_600_000;
const hace = (horas) => new Date(AHORA - horas * HORA).toISOString();
const FUENTES = ['waitlist', 'pedidos', 'stock', 'stockApp', 'prices', 'temporalPrices'];

/** Panel con datos inventados y un navegador simulado. */
function armar(datos = {}) {
  const els = {};
  const document = {
    getElementById: (id) => (els[id] ??= { style: {}, textContent: '', title: '' }),
  };
  const suma = vi.fn(resumen.computeDisponibleConStockTotal);
  const indexar = vi.fn(indice.indexarPorSku);
  const window = {
    __phase0: {
      pure: {
        ...stock,
        stockAgregados: agregados,
        stockIndiceSku: { ...indice, indexarPorSku: indexar },
        waitlistSidebarSummary: { ...resumen, computeDisponibleConStockTotal: suma },
      },
    },
    ...datos.window,
  };
  const libres = [];
  const vista = {};
  const api = new Function(
    'window',
    'document',
    'd',
    'requestIdleCallback',
    'cancelIdleCallback',
    'IntersectionObserver',
    'fbDb',
    `var globalPedidos = d.pedidos || [], revisionWaitlist = d.espera || [];
     var userRole = d.rol || 'admin', currentUser = { uid: 'u1' };
     var STOCK_WAREHOUSE_BREAKDOWN = d.stock || {};
     const getStockDisponibleVenta = (s) => Number((STOCK_WAREHOUSE_BREAKDOWN[s] || {})['11'] || 0);
     const getStockQty = () => null;
     const getDefaultPrice = (s) => (d.precios || {})[s] || 0;
     ${CODIGO}
     return {
       avisar: _scheduleWaitlistDisponibleRefresh,
       dibujar: _renderWaitlistDisponibleCard,
       limpiar: _clearWaitlistDisponibleRefresh,
       lista: (l) => { _slftWlDisponibleList = l; },
       pedidos: (p) => { globalPedidos = p; },
       usuario: (u) => { currentUser = u; },
     };`
  )(
    window,
    document,
    datos,
    datos.sinIdle
      ? undefined
      : (fn, opts) => {
          libres.push({ fn, opts });
          return libres.length;
        },
    (id) => {
      if (libres[id - 1]) libres[id - 1].fn = () => {};
    },
    datos.sinObservador
      ? undefined
      : class {
          constructor(fn) {
            vista.cambiar = (visible) => fn([{ isIntersecting: visible }]);
          }
          observe() {}
        },
    datos.fbDb
  );
  api.lista(datos.espera || []);
  const val = document.getElementById('slft-wl-disp-val');
  return {
    ...api,
    suma,
    indexar,
    libres,
    ver: (visible) => vista.cambiar?.(visible),
    /** Deja correr la espera corta y después el "navegador libre". */
    correr() {
      vi.advanceTimersByTime(60);
      for (const l of libres.splice(0)) l.fn();
    },
    listo() {
      for (const f of FUENTES) api.avisar(f);
      this.correr();
      this.ver(true);
      this.correr();
    },
    importe: () => val.textContent,
    aviso: () => document.getElementById('slft-wl-disp-card').title,
  };
}

/** Pedidos y órdenes al azar, siempre los mismos para una semilla. */
function alAzar(semilla) {
  let s = semilla * 7919 + 1;
  const n = (max) => {
    s = (s * 48271) % 2147483647;
    return s % max;
  };
  const sku = () => ['ab-1', 'AB-1', 'AB-2', 'X 3', '004', 'Z5', 'Z6', 'Z7'][n(8)];
  const cc = () => ['C1', 'C2', ' C2 ', 'C3', ''][n(5)];
  const fecha = () => [hace(n(240)), hace(24 * 25 + n(24 * 50)), null][n(6) < 4 ? 0 : 1 + n(2)];
  const pedidos = Array.from({ length: 25 }, (_, i) => ({
    _fsId: `p${i}`,
    clientCardCode: cc(),
    clientName: `Cliente ${n(4)}`,
    closedAt: n(5) === 0 ? hace(1) : null,
    createdAt: fecha(),
    confirmedAt: fecha(),
    transferidoSAP: n(6) === 0 ? { orderDocEntry: 9 } : null,
    lines: Array.from({ length: n(6) }, () => ({
      code: n(15) === 0 ? null : sku(),
      state: ['ASIG', 'confirmed', 'BO', 'cancelled'][n(4)],
      qtyOpen: n(5),
      asigAt: fecha(),
      ...(n(5) === 0 && { enTransito: true }),
      ...(n(8) === 0 && { asigReserva: false }),
    })),
  }));
  const espera = Array.from({ length: 8 }, (_, i) => ({
    _id: `w${i}`,
    clientCardCode: cc(),
    clientName: `Cliente ${n(4)}`,
    ...(n(3) === 0 && { source: 'stock-asignado-batch' }),
    ...(n(5) === 0 && { pedidosOrigenes: ['p1'] }),
    items: Array.from({ length: 1 + n(5) }, () => ({ code: sku(), qty: n(8) })),
  }));
  const deposito = {};
  const precios = {};
  for (const k of ['AB-1', 'AB-2', 'X 3', '004', 'Z5', 'Z6']) {
    if (n(6)) deposito[k] = { 11: n(20), 12: n(5) };
    precios[k] = 100 + n(9000);
  }
  return { pedidos, espera, stock: deposito, precios };
}
const conTotalesDelServidor = (d) => ({
  ...d,
  rol: 'vendedor',
  window: {
    _stockAgregadosActive: true,
    _stockAgregadosHay: true,
    _stockAgregadosAsignadasBySku: { 'AB-1': 4, Z5: 2 },
    _stockAgregadosConfirmadasBySku: { 'AB-1': 1, 'AB-2': 6 },
  },
});

beforeEach(() => vi.useFakeTimers({ now: AHORA }));
afterEach(() => vi.useRealTimers());

describe('Importe de "Disponible"', () => {
  it('reparte el stock entre órdenes y descuenta reservas ajenas', () => {
    const p = armar({
      pedidos: [
        {
          _fsId: 'p1',
          clientCardCode: 'C1',
          confirmedAt: hace(5),
          lines: [
            { code: 'A', state: 'ASIG', qtyOpen: 3, asigAt: hace(5) },
            { code: 'A', state: 'BO', qtyOpen: 50 },
          ],
        },
        { _fsId: 'p2', closedAt: hace(1), lines: [{ code: 'A', state: 'ASIG', qtyOpen: 9 }] },
      ],
      espera: [
        { _id: 'w1', clientCardCode: 'C2', items: [{ code: 'a', qty: 6 }] },
        { _id: 'w2', clientCardCode: 'C3', items: [{ code: 'A', qty: 6 }] },
      ],
      stock: { A: { 11: 10 } },
      precios: { A: 100 },
    });
    p.listo();
    // 10 físicos − 3 reservados = 7 para repartir entre dos pedidos de 6.
    expect(p.importe()).toBe('$700');
    expect(p.aviso()).toContain('$1.200');
  });

  it('una reserva que vence entre dos cálculos deja de descontar', () => {
    const p = armar({
      pedidos: [
        {
          _fsId: 'p1',
          clientCardCode: 'C1',
          lines: [{ code: 'A', state: 'ASIG', qtyOpen: 4, asigAt: hace(7 * 24 - 1) }],
        },
      ],
      espera: [{ _id: 'w1', clientCardCode: 'C2', items: [{ code: 'A', qty: 9 }] }],
      stock: { A: { 11: 5 } },
      precios: { A: 10 },
    });
    p.listo();
    expect(p.importe()).toBe('$10');
    vi.setSystemTime(AHORA + 2 * HORA);
    p.avisar('stock');
    p.correr();
    expect(p.importe()).toBe('$50');
  });

  it('da lo mismo que siempre con datos al azar', () => {
    const salida = [];
    for (let i = 1; i <= 40; i++) {
      const d = alAzar(i);
      for (const datos of [d, conTotalesDelServidor(d)]) {
        const p = armar(datos);
        p.listo();
        salida.push(`${p.importe()} ${p.aviso().split('\n')[1] || ''}`.trim());
      }
    }
    expect(new Set(salida).size).toBeGreaterThan(30);
    expect(salida).toMatchSnapshot();
  });
});

describe('Índice por artículo', () => {
  const opts = { now: AHORA };
  const depsDe = (d, pedidos) => ({
    getStockFisico: (k) => Number(d.stock[k]?.['11'] || 0),
    pedidos,
    waitlistEntries: d.espera,
  });

  it('da el mismo desglose que recorrer todo, artículo por artículo', () => {
    for (let i = 1; i <= 150; i++) {
      const d = alAzar(i);
      const parcial = conTotalesDelServidor(d).window;
      const totales = agregados.buildAgregadosDeps({
        vistaParcial: true,
        active: true,
        asignadasBySku: parcial._stockAgregadosAsignadasBySku,
        confirmadasBySku: parcial._stockAgregadosConfirmadasBySku,
      });
      for (const extra of [{}, totales]) {
        const deps = { ...depsDe(d, d.pedidos), ...extra };
        const reducir = indice.indexarPorSku(d.pedidos, d.espera);
        for (const sku of ['AB-1', 'ab-1', 'AB-2', 'X 3', '004', 'Z5', 'Z7', 'NO-ESTA', '']) {
          for (const cc of ['C1', 'C2', '__TOTAL__']) {
            const conIndice = stock.getStockPorCliente(sku, cc, { ...deps, ...reducir(sku) }, opts);
            expect(conIndice).toEqual(stock.getStockPorCliente(sku, cc, deps, opts));
          }
        }
      }
    }
  });

  it('tolera datos vacíos o incompletos', () => {
    const reducir = indice.indexarPorSku(
      [null, {}, { lines: 'x' }, { lines: [null, {}] }],
      [null, {}]
    );
    expect(reducir('A')).toEqual({ pedidos: [], waitlistEntries: [] });
    expect(indice.indexarPorSku(null, undefined)('A').pedidos).toEqual([]);
  });

  it('no modifica los pedidos', () => {
    const d = alAzar(3);
    const copia = JSON.stringify(d);
    indice.indexarPorSku(d.pedidos, d.espera)('AB-1');
    expect(JSON.stringify(d)).toBe(copia);
  });
});

describe('Cuándo se calcula "Disponible"', () => {
  const datos = () => alAzar(5);

  it('varios avisos juntos hacen un solo cálculo, con lo último', () => {
    const p = armar(datos());
    p.listo();
    p.suma.mockClear();
    p.avisar('pedidos');
    vi.advanceTimersByTime(60);
    p.avisar('stock');
    p.pedidos([]);
    p.avisar('prices');
    expect(p.suma).not.toHaveBeenCalled();
    p.correr();
    p.correr();
    expect(p.suma).toHaveBeenCalledTimes(1);
    expect(p.indexar.mock.lastCall[0]).toEqual([]);
  });

  it('espera al navegador libre, un segundo como máximo', () => {
    const p = armar(datos());
    p.listo();
    p.avisar('stock');
    vi.advanceTimersByTime(60);
    expect(p.libres.at(-1).opts).toEqual({ timeout: 1000 });
  });

  it('sin requestIdleCallback (Safari) calcula igual', () => {
    const p = armar({ ...datos(), sinIdle: true });
    p.listo();
    expect(p.suma).toHaveBeenCalled();
  });

  it('buscar o cambiar de vendedor muestra el importe en el momento', () => {
    const p = armar(datos());
    p.listo();
    p.avisar('stock');
    p.suma.mockClear();
    p.dibujar([datos().espera[0]]);
    expect(p.suma).toHaveBeenCalledTimes(1);
    // El aviso que esperaba ya quedó incluido.
    p.correr();
    expect(p.suma).toHaveBeenCalledTimes(1);
  });

  it('con el panel oculto no calcula, y al aparecer muestra lo último', () => {
    const p = armar(datos());
    p.listo();
    p.ver(false);
    p.suma.mockClear();
    p.avisar('stock');
    p.correr();
    p.dibujar(datos().espera);
    expect(p.suma).not.toHaveBeenCalled();
    p.ver(true);
    expect(p.suma).toHaveBeenCalledTimes(1);
    p.ver(true);
    expect(p.suma).toHaveBeenCalledTimes(1);
  });

  it('sin IntersectionObserver calcula siempre', () => {
    const p = armar({ ...datos(), sinObservador: true });
    p.listo();
    expect(p.suma).toHaveBeenCalled();
  });

  it('si cambia el usuario mientras espera, no calcula', () => {
    for (const cambio of [(p) => p.usuario({ uid: 'u2' }), (p) => p.limpiar()]) {
      const p = armar(datos());
      p.listo();
      p.suma.mockClear();
      p.avisar('stock');
      vi.advanceTimersByTime(60);
      cambio(p);
      p.correr();
      expect(p.suma).not.toHaveBeenCalled();
    }
  });
});

describe('Interruptor stock_indice_por_sku_disabled', () => {
  const base = (get) => {
    const leer = vi.fn(get);
    return { leer, fbDb: { collection: () => ({ doc: () => ({ get: leer }) }) } };
  };
  const conFlags = (flags) => base(async () => ({ data: () => flags }));

  it('prendido usa el cálculo anterior, con el mismo importe', async () => {
    const d = alAzar(8);
    const normal = armar(d);
    normal.listo();
    const { fbDb, leer } = conFlags({ stock_indice_por_sku_disabled: true });
    const p = armar({ ...d, fbDb });
    p.listo();
    await vi.advanceTimersByTimeAsync(0);
    p.indexar.mockClear();
    p.suma.mockClear();
    p.correr();
    expect(p.suma).toHaveBeenCalledTimes(1);
    expect(p.indexar).not.toHaveBeenCalled();
    expect(p.importe()).toBe(normal.importe());
    expect(leer).toHaveBeenCalledTimes(1);
  });

  it('apagado, ausente o si falla la lectura, usa el índice', async () => {
    const casos = [
      conFlags({ stock_indice_por_sku_disabled: false }),
      conFlags(undefined),
      base(async () => {
        throw new Error('sin permiso');
      }),
    ];
    for (const { fbDb } of casos) {
      const p = armar({ ...alAzar(8), fbDb });
      p.listo();
      await vi.advanceTimersByTimeAsync(0);
      p.indexar.mockClear();
      p.avisar('stock');
      p.correr();
      expect(p.indexar).toHaveBeenCalledTimes(1);
    }
  });
});
