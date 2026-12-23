// Depósito NUR: guardar remitos, enlazarlos con su pedido y no escribir de más.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { detectAsigTransitions } from '../../functions/core/asig-transitions-core.js';
import { isEligibleForAutoSend } from '../../functions/core/auto-send-sap-core.js';
import { juntarFilas } from '../../functions/core/deposito-nur-planilla-core.js';
import {
  buscarFacturas,
  INDICE,
  sincronizarDeposito,
} from '../../functions/core/deposito-nur-sync-core.js';
import { shouldNotify } from '../../functions/core/notify-quotation-sent-core.js';
import { cambianReservas } from '../../functions/core/pedido-snapshot-core.js';
import { handlePlannerStageChanged } from '../../functions/core/planner-stage-change-core.js';
import { firestore } from './planner-sync-fakes.js';

const MIN = 60_000;
const DIA = 24 * 60 * MIN;
const T0 = Date.parse('2026-12-23T15:00:00.000Z');
const fila = (remito, x = {}) => ({
  categoria: 'F',
  remito,
  estado: 'PENDIENTE',
  recibido: '22/12/2026',
  ...x,
});
const pedido = (facturas, x = {}) => ({
  sapLinkage: { appliedInvoiceDocEntries: facturas },
  lines: [{ code: 'X1', qty: 1, qtyInvoiced: 1 }],
  updatedAt: 'no-tocar',
  ...x,
});
/** remitos: {folio: factura | null | 'ANULADO'} */
function sapRemitos(remitos, { caido = false, ignoraFiltro = false } = {}) {
  const consultas = [];
  return {
    consultas,
    fetch: vi.fn(async (u, init) => {
      const url = decodeURIComponent(String(u));
      if (url.endsWith('/Login')) {
        return new Response('{}', { headers: { 'set-cookie': 'B1SESSION=s; path=/' } });
      }
      if (url.endsWith('/Logout')) return new Response(null, { status: 204 });
      expect(init.method).toBe('GET');
      consultas.push(url);
      if (caido) return new Response('{}', { status: 503 });
      const pedidos = [...url.matchAll(/FolioNumberFrom eq (\d+)/g)].map((m) => m[1]);
      const value = Object.entries(remitos)
        .filter(([f]) => ignoraFiltro || pedidos.includes(f))
        .map(([f, factura]) => ({
          FolioNumberFrom: Number(f),
          Cancelled: factura === 'ANULADO' ? 'tYES' : 'tNO',
          DocumentLines: [
            factura === null
              ? { BaseType: 17, BaseEntry: 4 }
              : { BaseType: 13, BaseEntry: factura === 'ANULADO' ? 900 : factura },
          ],
        }));
      return new Response(JSON.stringify({ value }));
    }),
  };
}

let ahora;
beforeEach(() => {
  ahora = T0;
});
const correr = (db, s, filas, entregas = []) =>
  sincronizarDeposito({
    fbDb: db,
    fetch: s.fetch,
    sapConfig: { url: 'https://sap.test', companyDB: 'd', userName: 'u', password: 'p' },
    leerPlanilla: async () => juntarFilas(filas, entregas),
    now: () => new Date(ahora),
    log: vi.fn(),
  });
const deposito = (db, id) => db.datos.get(`pedidos/${id}`).depositoNur;

describe('enlace', () => {
  it('escribe en el pedido solo el campo nuevo', async () => {
    const db = firestore({ 'pedidos/a': pedido([50]) });
    const antes = structuredClone(db.datos.get('pedidos/a'));
    const r = await correr(db, sapRemitos({ 100001: 50 }), [fila(100001)]);
    const { depositoNur, ...resto } = db.datos.get('pedidos/a');
    expect(resto).toEqual(antes);
    expect(depositoNur).toEqual([
      {
        remito: '100001',
        estado: 'pendiente',
        recibidoEl: '2026-12-22T03:00:00.000Z',
        despachadoEl: null,
        entregadoEl: null,
        pendiente: true,
      },
    ]);
    expect(r).toMatchObject({
      leidos: 1,
      cambiados: 1,
      enlazados: 1,
      pedidosEscritos: 1,
      errores: [],
    });
  });
  it('una factura con varios pedidos llega a todos', async () => {
    const db = firestore({
      'pedidos/a': pedido([50]),
      'pedidos/b': pedido([50]),
      'pedidos/c': pedido([51]),
    });
    await correr(db, sapRemitos({ 100001: 50 }), [fila(100001)]);
    expect([deposito(db, 'a'), deposito(db, 'b')].map((d) => d.length)).toEqual([1, 1]);
    expect(deposito(db, 'c')).toBe(undefined);
  });
  it('un pedido con varias facturas junta sus remitos, en estados distintos', async () => {
    const db = firestore({ 'pedidos/a': pedido([50, 51, 52]) });
    await correr(db, sapRemitos({ 100001: 50, 100002: 51 }), [
      fila(100001, { despacho: '23/12/2026' }),
      fila(100002, { estado: 'PREPARADO' }),
    ]);
    expect(deposito(db, 'a').map((r) => [r.remito, r.estado, r.pendiente])).toEqual([
      ['100001', 'despachado', false],
      ['100002', 'preparado', true],
    ]);
  });
  it('la segunda salida sin despachar vuelve a dejarlo pendiente', async () => {
    const db = firestore({ 'pedidos/a': pedido([50]) });
    const s = sapRemitos({ 100001: 50 });
    const salio = fila(100001, { despacho: '20/12/2026' });
    await correr(db, s, [salio]);
    expect(deposito(db, 'a')[0].pendiente).toBe(false);
    await correr(db, s, [salio, fila(7100001, { estado: 'PREPARADO' })]);
    expect(deposito(db, 'a')[0]).toMatchObject({ estado: 'preparado', pendiente: true });
  });
  it('bike se guarda pero no se busca en SAP', async () => {
    const db = firestore({});
    const s = sapRemitos({});
    await correr(db, s, [fila(100001, { categoria: 'B' })]);
    expect(s.consultas).toEqual([]);
    expect(db.datos.get('remitos_nur/100001').enlace).toBe('no_aplica');
  });
  it('si el remito llega antes que la factura a la app, se enlaza después', async () => {
    const db = firestore({ 'pedidos/a': pedido([]) });
    const s = sapRemitos({ 100001: 50 });
    const r = await correr(db, s, [fila(100001)]);
    expect(r).toMatchObject({ sinEnlace: 1, pedidosEscritos: 0 });
    db.datos.set('pedidos/a', pedido([50]));
    ahora += 10 * MIN;
    await correr(db, s, [fila(100001)]);
    expect(deposito(db, 'a')).toHaveLength(1);
    expect(s.consultas).toHaveLength(1); // la factura ya se sabía
  });
  it('sin factura: el primer día insiste, después una vez por día y a los 7 deja', async () => {
    const db = firestore({});
    const s = sapRemitos({ 100001: null });
    const vuelta = async (ms) => {
      ahora = T0 + ms;
      const n = s.consultas.length;
      await correr(db, s, [fila(100001)]);
      return s.consultas.length - n;
    };
    expect(await vuelta(0)).toBe(1);
    expect(await vuelta(10 * MIN)).toBe(1);
    expect(await vuelta(DIA + 10 * MIN)).toBe(1);
    expect(await vuelta(DIA + 20 * MIN)).toBe(0);
    expect(await vuelta(2 * DIA + 20 * MIN)).toBe(1);
    expect(await vuelta(7 * DIA + 30 * MIN)).toBe(1);
    expect(db.datos.get('remitos_nur/100001').enlace).toBe('sin_factura');
    expect(await vuelta(9 * DIA)).toBe(0);
  });
});

describe('no escribir de más', () => {
  it('la misma lectura dos veces no escribe nada la segunda', async () => {
    const db = firestore({ 'pedidos/a': pedido([50]) });
    const s = sapRemitos({ 100001: 50 });
    await correr(db, s, [fila(100001)]);
    const n = db.escritos.length;
    const leidos = db.leidos();
    ahora += 10 * MIN;
    const r = await correr(db, s, [fila(100001)]);
    expect(db.escritos.length).toBe(n);
    expect(db.leidos() - leidos).toBe(1); // solo el índice
    expect(r).toMatchObject({ cambiados: 0, pedidosEscritos: 0 });
  });
  it('un remito que desaparece conserva su último estado', async () => {
    const db = firestore({ 'pedidos/a': pedido([50]) });
    const s = sapRemitos({ 100001: 50, 100002: 60 });
    await correr(db, s, [fila(100001)]);
    const guardado = structuredClone(db.datos.get('remitos_nur/100001'));
    await correr(db, s, [fila(100002)]);
    expect(db.datos.get('remitos_nur/100001')).toEqual(guardado);
    expect(deposito(db, 'a')).toHaveLength(1);
  });
  it('una fecha corregida sigue a la planilla y queda en el historial', async () => {
    const db = firestore({ 'pedidos/a': pedido([50]) });
    const s = sapRemitos({ 100001: 50 });
    await correr(db, s, [fila(100001, { despacho: '22/12/2026' })]);
    await correr(db, s, [fila(100001)]);
    expect(deposito(db, 'a')[0]).toMatchObject({
      estado: 'pendiente',
      despachadoEl: null,
      pendiente: true,
    });
    expect(db.datos.get('remitos_nur/100001').historial).toEqual([
      {
        campo: 'estado',
        antes: 'despachado',
        despues: 'pendiente',
        detectadoEl: '2026-12-23T15:00:00.000Z',
      },
      {
        campo: 'despachadoEl',
        antes: '2026-12-22T03:00:00.000Z',
        despues: null,
        detectadoEl: '2026-12-23T15:00:00.000Z',
      },
    ]);
  });
  it('una planilla sin remitos es un error, no un cambio', async () => {
    const db = firestore({});
    await expect(correr(db, sapRemitos({}), [])).rejects.toThrow('sin remitos');
    expect(db.escritos).toEqual([]);
  });
  it('no carga remitos nuevos de hace más de 90 días', async () => {
    const db = firestore({});
    const r = await correr(db, sapRemitos({}), [
      fila(100001, { recibido: '01/08/2026', despacho: '02/08/2026' }),
      fila(100002),
    ]);
    expect(r.cambiados).toBe(1);
    expect(db.datos.has('remitos_nur/100001')).toBe(false);
  });
  it('de a tandas, primero los más nuevos', async () => {
    const db = firestore({});
    const filas = Array.from({ length: 250 }, (_, i) => fila(100000 + i, { categoria: 'B' }));
    expect(await correr(db, sapRemitos({}), filas)).toMatchObject({ cambiados: 200, faltan: 50 });
    expect(db.datos.has('remitos_nur/100249')).toBe(true);
    expect(db.datos.has('remitos_nur/100049')).toBe(false);
    expect(await correr(db, sapRemitos({}), filas)).toMatchObject({ cambiados: 50, faltan: 0 });
  });
});

describe('fallas', () => {
  it('SAP caído: guarda el estado y enlaza en la vuelta siguiente', async () => {
    const db = firestore({ 'pedidos/a': pedido([50]) });
    const r = await correr(db, sapRemitos({}, { caido: true }), [fila(100001)]);
    expect(r.errores).toHaveLength(1);
    expect(db.datos.get('remitos_nur/100001').salida.estado).toBe('pendiente');
    ahora += 10 * MIN;
    await correr(db, sapRemitos({ 100001: 50 }), [fila(100001)]);
    expect(deposito(db, 'a')).toHaveLength(1);
  });
  it('SAP caído no frena los cambios de remitos ya enlazados', async () => {
    const db = firestore({ 'pedidos/a': pedido([50]) });
    await correr(db, sapRemitos({ 100001: 50 }), [fila(100001)]);
    const r = await correr(db, sapRemitos({}, { caido: true }), [
      fila(100001, { despacho: '23/12/2026' }),
      fila(100002),
    ]);
    expect(r.errores).toHaveLength(1);
    expect(deposito(db, 'a')[0].estado).toBe('despachado');
  });
  it('si no se puede escribir un pedido, lo reintenta', async () => {
    const db = firestore({ 'pedidos/a': pedido([50]) });
    const doc = db.collection;
    let falla = true;
    db.collection = (c) => ({
      ...doc(c),
      doc: (id) => {
        const ref = doc(c).doc(id);
        if (c === 'pedidos' && falla)
          ref.update = async () => {
            throw new Error('ocupado');
          };
        return ref;
      },
    });
    const s = sapRemitos({ 100001: 50 });
    expect((await correr(db, s, [fila(100001)])).errores).toHaveLength(1);
    falla = false;
    await correr(db, s, [fila(100001)]);
    expect(deposito(db, 'a')).toHaveLength(1);
  });
});

describe('hallazgos de la revisión', () => {
  it('muchos remitos ajenos a la app no frenan a los demás', async () => {
    const db = firestore({ 'pedidos/a': pedido([50]) });
    const filas = Array.from({ length: 450 }, (_, i) => fila(100001 + i));
    const s = sapRemitos({ 100001: 50 }); // el más viejo es el único de la app
    for (let i = 0; i < 4; i++) {
      await correr(db, s, filas);
      ahora += 10 * MIN;
    }
    expect(deposito(db, 'a')).toHaveLength(1);
  });
  it('un pedido que recibe la factura después que otro también entra', async () => {
    const db = firestore({ 'pedidos/a': pedido([50]), 'pedidos/b': pedido([]) });
    const s = sapRemitos({ 100001: 50 });
    await correr(db, s, [fila(100001)]);
    db.datos.set('pedidos/b', pedido([50]));
    ahora += 61 * MIN;
    const r = await correr(db, s, [fila(100001)]);
    expect(deposito(db, 'b')).toHaveLength(1);
    expect(r).toMatchObject({ pedidosEscritos: 1, enlazados: 0, sinEnlace: 0 });
    ahora = T0 + 8 * DIA;
    await correr(db, s, [fila(100001)]);
    expect(JSON.parse(db.datos.get(INDICE).pendientes)).toEqual({});
  });
  it('el orden de los campos guardados no cuenta como cambio', async () => {
    const alReves = (v) =>
      Array.isArray(v)
        ? v.map(alReves)
        : v && typeof v === 'object'
          ? Object.fromEntries(
              Object.entries(v)
                .reverse()
                .map(([k, x]) => [k, alReves(x)])
            )
          : v;
    const db = firestore({ 'pedidos/a': pedido([50]) });
    const s = sapRemitos({ 100001: 50 });
    await correr(db, s, [fila(100001)]);
    for (const id of ['pedidos/a', 'remitos_nur/100001']) {
      db.datos.set(id, alReves(db.datos.get(id)));
    }
    db.datos.delete(INDICE);
    const n = db.escritos.length;
    expect((await correr(db, s, [fila(100001)])).pedidosEscritos).toBe(0);
    expect(db.escritos.length - n).toBe(1); // solo el índice
  });
  it('una fecha que no se puede leer conserva la que ya se sabía', async () => {
    const db = firestore({ 'pedidos/a': pedido([50]) });
    const s = sapRemitos({ 100001: 50 });
    await correr(db, s, [fila(100001)], [{ remito: 100001, despacho: '22/12/2026' }]);
    await correr(db, s, [fila(100001)], [{ remito: 100001, despacho: '#REF!' }]);
    expect(deposito(db, 'a')[0]).toMatchObject({ estado: 'despachado', pendiente: false });
    expect(db.datos.get('remitos_nur/100001').salida).not.toHaveProperty('noLeidos');
  });
  it('si de golpe desaparecen muchas salidas, no guarda nada', async () => {
    const db = firestore({});
    const filas = Array.from({ length: 30 }, (_, i) => fila(100001 + i));
    const entregas = filas.map((f) => ({ remito: f.remito, despacho: '22/12/2026' }));
    await correr(db, sapRemitos({}), filas, entregas);
    const n = db.escritos.length;
    await expect(correr(db, sapRemitos({}), filas, [])).rejects.toThrow('30 remitos');
    expect(db.escritos.length).toBe(n);
  });
  it('dos filas de entrega del mismo remito se completan entre sí', () => {
    const { remitos } = juntarFilas(
      [fila(100001)],
      [
        { remito: 100001, despacho: '22/12/2026' },
        { remito: 100001, despacho: '', transportista: 'T' },
      ]
    );
    expect(remitos.get('100001')).toMatchObject({
      transportista: 'T',
      salida: { estado: 'despachado' },
    });
  });
  it('si corrigen la categoría de bike a pesca, se enlaza', async () => {
    const db = firestore({ 'pedidos/a': pedido([50]) });
    const s = sapRemitos({ 100001: 50 });
    await correr(db, s, [fila(100001, { categoria: 'B' })]);
    await correr(db, s, [fila(100001)]);
    expect(deposito(db, 'a')).toHaveLength(1);
  });
  it('informa cuándo cambió algo por última vez', async () => {
    const db = firestore({});
    await correr(db, sapRemitos({}), [fila(100001)]);
    ahora += DIA;
    const r = await correr(db, sapRemitos({}), [fila(100001)]);
    expect(r.ultimoCambioEl).toBe(new Date(T0).toISOString());
  });
});

describe('buscarFacturas', () => {
  const deps = (s) => ({ fetch: s.fetch, sapConfig: { url: 'https://sap.test' } });
  it('pide de a 20 y descarta anulados', async () => {
    const s = sapRemitos({ 100000: 7, 100001: 'ANULADO', 100002: null });
    const lista = Array.from({ length: 45 }, (_, i) => String(100000 + i));
    const r = await buscarFacturas({ cookie: 'x' }, deps(s), lista);
    expect(s.consultas).toHaveLength(3);
    expect([...r]).toEqual([['100000', [7]]]);
  });
  it('si SAP ignora el filtro, no toma remitos que no se pidieron', async () => {
    const s = sapRemitos({ 100000: 7, 200000: 8 }, { ignoraFiltro: true });
    expect([...(await buscarFacturas({ cookie: 'x' }, deps(s), ['100000']))]).toEqual([
      ['100000', [7]],
    ]);
  });
});

describe('escribir depositoNur no despierta a los demás procesos de pedidos', () => {
  const base = {
    stage: 'confirmed',
    vendorAssigned: 'VENDEDOR A',
    transferidoSAP: { docNum: 1, orderDocEntry: 2 },
    lines: [{ code: 'X1', qty: 1, qtyInvoiced: 1, state: 'confirmed' }],
  };
  it.each([
    ['facturado', base],
    ['cobrado', { ...base, paidStatus: 'paid' }],
  ])('%s', async (_n, antes) => {
    const despues = { ...antes, depositoNur: [{ remito: '1', pendiente: true }] };
    for (const [a, d] of [
      [antes, despues],
      [despues, antes],
    ]) {
      expect(cambianReservas(a, d)).toBe(false);
      expect(detectAsigTransitions('p', a, d)).toEqual([]);
      expect(shouldNotify(a, d)).toBe(false);
      expect(isEligibleForAutoSend(a, d).eligible).toBe(false);
      const transporter = { sendMail: vi.fn() };
      const db = firestore({});
      await handlePlannerStageChanged(
        {
          params: { id: 'p' },
          data: { before: { data: () => a, exists: true }, after: { data: () => d, exists: true } },
        },
        {
          db,
          transporter,
          log: { log() {}, info() {}, warn() {}, error() {} },
          now: () => new Date(T0),
        }
      );
      expect(transporter.sendMail).not.toHaveBeenCalled();
      expect(db.escritos).toEqual([]);
    }
  });
});

it('el índice no guarda datos de clientes', async () => {
  const db = firestore({});
  await correr(db, sapRemitos({}), [fila(100001, { razon: 'CLIENTE X' })]);
  expect(JSON.stringify([...db.datos])).not.toContain('CLIENTE X');
  expect(Object.keys(db.datos.get(INDICE)).sort()).toEqual([
    'huellas',
    'pendientes',
    'ultimoCambioEl',
  ]);
});
