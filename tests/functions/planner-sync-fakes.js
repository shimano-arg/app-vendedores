// Firestore y SAP de mentira para las pruebas de sincronización del Planner.
import { vi } from 'vitest';
import { plannerFastSync } from '../../functions/core/planner-fast-sync-core.js';

export const ESTADO = 'app_config/planner_fast_sync';
export const FACTURAS = 'app_config/sap_sync_state';

const leer = (o, ruta) => ruta.split('.').reduce((x, k) => x?.[k], o);
function poner(o, ruta, v) {
  const claves = ruta.split('.');
  const ultima = claves.pop();
  let x = o;
  for (const k of claves) {
    x[k] = { ...(x[k] || {}) };
    x = x[k];
  }
  x[ultima] = v;
}

export function firestore(inicial) {
  const datos = new Map(Object.entries(structuredClone(inicial)));
  const escritos = [];
  let leidos = 0;
  const ref = (ruta) => ({
    ruta,
    get: async () => {
      leidos++;
      return { exists: datos.has(ruta), id: ruta.split('/')[1], data: () => datos.get(ruta) };
    },
    set: async (v, op) => {
      escritos.push(ruta);
      datos.set(ruta, op?.merge ? { ...datos.get(ruta), ...v } : v);
    },
    update: async (v) => {
      escritos.push(ruta);
      const doc = { ...datos.get(ruta) };
      for (const [k, x] of Object.entries(v)) poner(doc, k, x);
      datos.set(ruta, doc);
    },
  });
  const cumple = {
    '==': (a, b) => a === b,
    '>': (a, b) => typeof a === typeof b && a > b,
    in: (a, b) => b.includes(a),
    'array-contains-any': (a, b) => Array.isArray(a) && a.some((x) => b.includes(x)),
  };
  const consulta = (c, filtros) => ({
    where: (...f) => consulta(c, [...filtros, f]),
    get: async () => {
      const r = [...datos]
        .filter(
          ([k, d]) =>
            k.startsWith(`${c}/`) &&
            filtros.every(([campo, op, valor]) => cumple[op](leer(d, campo), valor))
        )
        .map(([k, d]) => ({ id: k.split('/')[1], data: () => d }));
      leidos += r.length;
      return { forEach: (f) => r.forEach(f) };
    },
  });
  return {
    datos,
    escritos,
    leidos: () => leidos,
    doc: ref,
    collection: (c) => ({
      doc: (id) => ref(`${c}/${id}`),
      where: (...f) => consulta(c, [f]),
    }),
    runTransaction: (f) =>
      f({ get: (r) => r.get(), update: (r, v) => r.update(v), set: (r, v, op) => r.set(v, op) }),
  };
}

export function sap({ ordenes = [], facturas = [], pagos = [], estado = {} } = {}) {
  const pedidos = [];
  const tablas = { Orders: ordenes, Invoices: facturas, IncomingPayments: pagos };
  return {
    pedidos,
    fetch: vi.fn(async (u) => {
      const url = decodeURIComponent(String(u));
      pedidos.push(url);
      if (url.endsWith('/Login')) {
        return new Response('{}', {
          status: estado.Login || 200,
          headers: { 'set-cookie': 'B1SESSION=s; path=/' },
        });
      }
      if (url.endsWith('/Logout')) return new Response(null, { status: 204 });
      const [, tabla, uno] = url.match(/\/b1s\/v1\/(\w+)(?:\((\d+)\))?/);
      if (estado[tabla]) return new Response('{}', { status: estado[tabla] });
      const filas = tablas[tabla];
      if (uno) {
        const f = filas.find((x) => x.DocEntry === Number(uno));
        return new Response(JSON.stringify(f || {}), { status: f ? 200 : 404 });
      }
      const ids = [...url.matchAll(/DocEntry eq (\d+)/g)].map((m) => Number(m[1]));
      if (ids.length) {
        const f = filas.filter((x) => ids.includes(x.DocEntry)).slice(0, 20);
        return new Response(JSON.stringify({ value: f }));
      }
      if (url.includes('DocEntry desc')) {
        const f = [...filas].sort((a, b) => b.DocEntry - a.DocEntry).slice(0, 1);
        return new Response(JSON.stringify({ value: f }));
      }
      const desde = Number(url.match(/DocEntry gt (\d+)/)[1]);
      const cliente = url.match(/CardCode eq '([^']+)'/)?.[1];
      const f = filas
        .filter((x) => x.DocEntry > desde && (!cliente || x.CardCode === cliente))
        .slice(0, 20);
      return new Response(JSON.stringify({ value: f }));
    }),
  };
}

export const orden = (de, oferta, x = {}) => ({
  DocEntry: de,
  DocNum: 20000 + de,
  DocumentLines: [{ LineNum: 0, BaseType: 23, BaseEntry: oferta, BaseLine: 0 }],
  ...x,
});
export const listo = { lastOrderDocEntry: 10, sugeridasHasta: 10, lastPaymentDocEntry: 5 };
export const correr = (db, s, x = {}) =>
  plannerFastSync({
    fetch: s.fetch,
    sapConfig: { url: 'https://sap.test', companyDB: 'd', userName: 'u', password: 'p' },
    fbDb: db,
    log: vi.fn(),
    now: () => new Date('2026-12-15T15:00:00Z'),
    ...x,
  });
