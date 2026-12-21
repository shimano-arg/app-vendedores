// @ts-check
/**
 * Plan de demanda: cálculo nocturno de la referencia (lo vendido el año
 * anterior por vendedor y artículo) y del stock libre de hoy. Lo lee
 * planDemandaCF para mostrarlo en la grilla. No escribe en BigQuery ni en SAP.
 */
import { normalizarConfigPlan } from './plan-demanda-acceso.js';
import { plazoSugerido, sumarMeses } from './plan-demanda-core.js';
import {
  CONSULTA_PLAZOS,
  CONSULTA_REFERENCIA,
  prepararReferencia,
  stockLibrePorSku,
} from './plan-demanda-datos.js';
import { hoyArgentina } from './recomendados-datos.js';

const COL = 'plan_demanda_referencia';
const ARTICULOS = 'plan_demanda_articulos';
const STOCK = '_stock';
const LOTE = 400;
const TOPE_BYTES = String(5 * 1024 ** 3);

/**
 * @param {{ db: any, bq: any, ahora: number, log?: (m: string) => void }} deps
 * @returns {Promise<{ ok: boolean, detalle: string }>}
 */
export async function correrReferenciaPlan({ db, bq, ahora }) {
  const cfg = normalizarConfigPlan((await db.doc('app_config/plan_demanda_config').get()).data());
  if (cfg.pausado) return { ok: true, detalle: 'en pausa' };
  const desde = `${sumarMeses(hoyArgentina(ahora).slice(0, 7), -12)}-01`;
  const [filas, snapshot, pedidos, previos, filasPlazos, trozos, articulos] = await Promise.all([
    bq
      .query({
        query: CONSULTA_REFERENCIA,
        maximumBytesBilled: TOPE_BYTES,
        params: { desde, vendedores: [] },
        types: { desde: 'STRING', vendedores: ['STRING'] },
      })
      .then((/** @type {any[]} */ r) => r[0]),
    db
      .doc('app_config/stock_snapshot')
      .get()
      .then((/** @type {any} */ d) => d.data() || {}),
    db
      .collection('pedidos')
      .where('closedAt', '==', null)
      .get()
      .then((/** @type {any} */ s) => s.docs.map((/** @type {any} */ d) => d.data())),
    db
      .collection(COL)
      .get()
      .then((/** @type {any} */ s) => s.docs.map((/** @type {any} */ d) => d.id)),
    bq
      .query({ query: CONSULTA_PLAZOS, maximumBytesBilled: TOPE_BYTES })
      .then((/** @type {any[]} */ r) => r[0]),
    db.collection('product_catalog').get(),
    db.collection(ARTICULOS).get(),
  ]);
  const referencia = prepararReferencia(filas);
  const anteriores = previos.filter((/** @type {string} */ id) => id !== STOCK);
  if (referencia.size === 0 && anteriores.length > 0)
    return {
      ok: false,
      detalle: `BigQuery no trajo filas; quedan las ${anteriores.length} anteriores`,
    };
  if (anteriores.length >= 50 && referencia.size < anteriores.length / 2)
    return {
      ok: false,
      detalle: `cantidad sospechosa: ${referencia.size} contra ${anteriores.length}`,
    };
  const stock = Object.fromEntries(stockLibrePorSku({ snapshot, pedidos, ahora }));

  /** @type {((b: any) => void)[]} */
  const ops = [];
  for (const [clave, porMes] of referencia) {
    const [vendorKey, itemCode] = clave.split('__');
    ops.push((b) =>
      b.set(db.collection(COL).doc(clave), { vendorKey, itemCode, porMes, calculadoAt: ahora })
    );
  }
  ops.push((b) => b.set(db.collection(COL).doc(STOCK), { porSku: stock, calculadoAt: ahora }));
  const sugeridos = cambiosDePlazo({ filasPlazos, trozos, articulos });
  for (const [itemCode, valor] of sugeridos)
    ops.push((b) =>
      b.set(
        db.collection(ARTICULOS).doc(itemCode),
        { itemCode, plazoSugerido: valor },
        { merge: true }
      )
    );
  const borrados = anteriores.filter((/** @type {string} */ id) => !referencia.has(id));
  for (const id of borrados) ops.push((b) => b.delete(db.collection(COL).doc(id)));
  for (let i = 0; i < ops.length; i += LOTE) {
    const b = db.batch();
    for (const op of ops.slice(i, i + LOTE)) op(b);
    await b.commit();
  }
  return {
    ok: true,
    detalle: `${referencia.size} pares, ${Object.keys(stock).length} artículos con stock, ${borrados.length} borrados, ${sugeridos.size} plazos sugeridos`,
  };
}

/**
 * Plazo sugerido (mediana de meses entre la orden y la fecha pedida) de cada
 * artículo del catálogo, solo los que cambiaron contra lo guardado.
 * @param {{ filasPlazos: any[], trozos: any, articulos: any }} x
 * @returns {Map<string, number|null>}
 */
function cambiosDePlazo({ filasPlazos, trozos, articulos }) {
  /** @type {Map<string, { docDate: string, reqDate: string|null }[]>} */
  const lineas = new Map();
  for (const f of filasPlazos || []) {
    const k = String(f.sku ?? '')
      .trim()
      .toUpperCase();
    if (!lineas.has(k)) lineas.set(k, []);
    lineas.get(k)?.push({ docDate: String(f.doc_date ?? ''), reqDate: f.req ?? null });
  }
  /** @type {Map<string, any>} */
  const guardados = new Map(articulos.docs.map((/** @type {any} */ d) => [d.id, d.data()]));
  /** @type {Map<string, number|null>} */
  const out = new Map();
  for (const t of trozos.docs)
    for (const it of t.data()?.items || []) {
      const code = String(it.code ?? '')
        .trim()
        .toUpperCase();
      if (!code) continue;
      const nuevo = lineas.has(code) ? plazoSugerido(lineas.get(code) || []) : null;
      const previo = guardados.get(code)?.plazoSugerido;
      const antes = Number.isInteger(previo) ? previo : null;
      if (nuevo !== antes && !(nuevo === null && !guardados.has(code))) out.set(code, nuevo);
    }
  return out;
}
