// @ts-check
/**
 * Guardar carga en lista de espera: entrada y renglones (puro, sin Firestore).
 *
 * `leerEntrada` valida y deja pasar solo los campos que arman las cargas.
 * `armarItems` junta la carga con las órdenes abiertas y aplica las decisiones:
 * queda un renglón por SKU con sus unidades asignadas + `qtyRenglon`.
 */
import { skuDe, sueltasDe } from './backorder-carga.js';
import {
  buildAsigRefsForLine,
  dedupeLinesByCode,
  mergeLinesFromOrders,
} from './unificar-ordenes.js';

/**
 * @typedef {{ sku: string, x: number, y: number, e: number, q: number, n: number,
 *   qtyRenglon: number, quitarDePedidos: number }} Decidida
 */

const MAX_ITEMS = 500;
const REQUEST_ID = /^[A-Za-z0-9_-]{8,80}$/;

/** Campos simples (texto o número) que arman las cargas de la app. */
const CAMPOS_ORDEN = [
  'clientName',
  'clientProvince',
  'clientLocality',
  'vendorAssigned',
  'ownerVendor',
  'assignedVendorUid',
  'assignedVendorEmail',
  'assignedVendorReason',
  'ownerDisplayName',
  'orderNumber',
  'deliveryMethod',
  'observaciones',
  'source',
  'fromPedidoFsId',
  'fromPedidoMonth',
];
const CAMPOS_ITEM = ['desc', 'precio', 'firstStockTotal', 'firstBackorder', 'firstDisponible'];

/** @param {any} v */
const esSimple = (v) => typeof v === 'string' || Number.isFinite(v);
/** @param {any} v @returns {any[]} */
const lista = (v) => (Array.isArray(v) ? v : []);
/** @param {any} v */
const num = (v) => Number(v) || 0;

/**
 * @param {any} origen
 * @param {string[]} campos
 * @param {(v: any) => boolean} vale
 * @returns {Record<string, any>}
 */
function tomar(origen, campos, vale) {
  return Object.fromEntries(campos.filter((k) => vale(origen[k])).map((k) => [k, origen[k]]));
}

/** @param {any} it @returns {any} */
function leerItem(it) {
  const asigRefs = lista(it.asigRefs)
    .filter((r) => r && typeof r.pedidoId === 'string' && Number.isInteger(r.lineIndex))
    .map((r) => ({
      pedidoId: r.pedidoId,
      lineIndex: r.lineIndex,
      sku: String(r.sku || it.code).trim(),
      qtyAsignada: Math.max(0, num(r.qtyAsignada)),
    }));
  return {
    code: it.code.trim(),
    qty: it.qty,
    ...tomar(it, CAMPOS_ITEM, (v) => v === null || esSimple(v)),
    ...(asigRefs.length && { origen: 'stock-asignado', asigRefs }),
  };
}

/**
 * @param {any} payload
 * @returns {{ ok: true, requestId: string, cardCode: string, orden: Record<string, any>,
 *     items: any[], sourceLabel: string, decisiones: any[], otros: any[],
 *     unificarCon: unknown, excluirPedidoId: unknown }
 *   | { ok: false, errorCode: 'VALIDATION_ERROR', message: string }}
 */
export function leerEntrada(payload) {
  /** @param {string} message @returns {{ ok: false, errorCode: 'VALIDATION_ERROR', message: string }} */
  const mal = (message) => ({ ok: false, errorCode: 'VALIDATION_ERROR', message });
  const { requestId, orden: cruda, sourceLabel, decisiones, otros } = payload || {};
  if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId)) {
    return mal('No se pudo identificar el envío. Volvé a guardar el pedido.');
  }
  const crudos = cruda?.items;
  if (!Array.isArray(crudos) || crudos.length === 0) return mal('El pedido no tiene productos.');
  if (crudos.length > MAX_ITEMS) {
    return mal(`El pedido supera los ${MAX_ITEMS} productos. Dividilo en dos.`);
  }
  if (crudos.some((it) => typeof it?.code !== 'string' || !it.code.trim())) {
    return mal('Hay un producto sin código. Revisá el pedido.');
  }
  const mala = crudos.find((it) => !Number.isInteger(it.qty) || it.qty <= 0);
  if (mala) {
    return mal(
      `Revisá la cantidad de ${mala.code.trim()}: tiene que ser un número entero mayor a 0.`
    );
  }
  const cardCode = typeof cruda.clientCardCode === 'string' ? cruda.clientCardCode.trim() : '';
  if (cardCode.includes('/')) return mal('El código del cliente no es válido.');

  const orden = tomar(cruda, CAMPOS_ORDEN, esSimple);
  orden.clientCardCode = cardCode;
  if (typeof orden.observaciones === 'string') {
    orden.observaciones = orden.observaciones.slice(0, 1000);
  }
  if (cruda.fromBorrador === true) orden.fromBorrador = true;
  if (cruda.deliveryDetails && typeof cruda.deliveryDetails === 'object') {
    const campos = Object.keys(cruda.deliveryDetails);
    orden.deliveryDetails = tomar(cruda.deliveryDetails, campos, (v) => typeof v === 'string');
  }
  return {
    ok: true,
    requestId,
    cardCode,
    orden,
    items: dedupeLinesByCode(crudos.map(leerItem)).lines,
    sourceLabel: typeof sourceLabel === 'string' && sourceLabel ? sourceLabel : 'creacion_manual',
    decisiones: lista(decisiones),
    otros: lista(otros),
    unificarCon: payload.unificarCon,
    excluirPedidoId: payload.excluirPedidoId,
  };
}

/**
 * Renglones de una orden en espera. Si lo asignado figura solo en
 * `pedidosOrigenes`, lo pasa al renglón (igual que "Pasar a Pendientes").
 * @param {any} orden
 * @returns {any[]}
 */
export function itemsDeEspera(orden) {
  return lista(orden?.items)
    .filter(Boolean)
    .map((it) => {
      if (lista(it.asigRefs).length) return it;
      const asigRefs = buildAsigRefsForLine(skuDe(it), orden.pedidosOrigenes);
      return asigRefs.length ? { ...it, origen: 'stock-asignado', asigRefs } : it;
    });
}

/** Unidades asignadas que de verdad lleva el renglón. @param {any} item */
const asignadasDe = (item) => num(item.qty) - sueltasDe(item);

/**
 * Achica las refs hasta sumar `tope`: si alguien bajó a mano un renglón
 * asignado, las unidades que sacó no vuelven a la orden.
 * @param {any[]} refs
 * @param {number} tope
 * @returns {any[]}
 */
function recortarRefs(refs, tope) {
  let resto = tope;
  return refs.flatMap((r) => {
    const qtyAsignada = Math.min(num(r.qtyAsignada), resto);
    resto -= qtyAsignada;
    return qtyAsignada > 0 ? [{ ...r, qtyAsignada }] : [];
  });
}

/**
 * @param {any} fila
 * @param {number} qty
 */
const conCantidad = (fila, qty) => ({ ...fila, qty, ...('qtyOpen' in fila && { qtyOpen: qty }) });

/**
 * Renglón sin decisión: queda como lo deja la unificación. La marca se
 * conserva solo si la cantidad suelta no cambió al sumar.
 * @param {any} fila
 * @param {any} previa primer renglón de ese SKU antes de unificar
 */
function filaSinDecidir(fila, previa) {
  if (num(fila.qty) === num(previa.qty)) return fila;
  const out = conCantidad(fila, fila.qty);
  if (sueltasDe(fila) !== sueltasDe(previa)) delete out.boCarga;
  return out;
}

/**
 * @param {any} fila renglón unificado
 * @param {any[]} fuentes renglones de ese SKU antes de unificar
 * @param {Decidida} d
 * @param {string} requestId
 * @returns {any[]} vacío si el renglón quedó en 0
 */
function filaDecidida(fila, fuentes, d, requestId) {
  const refs = lista(fila.asigRefs);
  // La misma ref puede venir en dos fuentes: no contarla dos veces.
  const asignadas = Math.min(
    fuentes.reduce((s, it) => s + asignadasDe(it), 0),
    refs.reduce((s, r) => s + num(r.qtyAsignada), 0)
  );
  const qty = asignadas + d.qtyRenglon;
  if (qty <= 0) return [];
  const out = conCantidad(fila, qty);
  if (asignadas > 0) {
    out.asigRefs = recortarRefs(refs, asignadas);
  } else {
    delete out.asigRefs;
    delete out.origen;
  }
  out.boCarga = { v: 1, e: d.e, n: d.n, q: d.q, qty: d.qtyRenglon, requestId };
  return [out];
}

/**
 * Renglones finales de la orden, uno por SKU.
 * @param {{ abiertas: any[], nuevos: any[], decididas: Decidida[], requestId: string }} a
 *   `abiertas[0]` es la orden que se conserva; el resto se absorbe.
 * @returns {any[]}
 */
export function armarItems({ abiertas, nuevos, decididas, requestId }) {
  const [target, ...otras] = abiertas;
  const previos = target ? itemsDeEspera(target) : [];
  const importadas = [
    { orderNumber: 0, lines: nuevos },
    ...otras.map((o) => ({ orderNumber: num(o.orderNumber), lines: itemsDeEspera(o) })),
  ];
  /** @type {any[]} */
  const filas = target ? mergeLinesFromOrders(previos, importadas).mergedLines : nuevos;

  /** @type {Map<string, any[]>} */
  const fuentes = new Map();
  for (const it of [...previos, ...importadas.flatMap((o) => o.lines)]) {
    fuentes.set(skuDe(it), [...(fuentes.get(skuDe(it)) || []), it]);
  }
  const porSku = new Map(decididas.map((d) => [d.sku, d]));
  return filas.flatMap((fila) => {
    const propias = fuentes.get(skuDe(fila)) || [fila];
    const d = porSku.get(skuDe(fila));
    // Un SKU de "otros" que acá solo tiene asignadas no espera nada suelto.
    const decide = d && (d.y > 0 || propias.some((it) => sueltasDe(it) > 0));
    return decide ? filaDecidida(fila, propias, d, requestId) : [filaSinDecidir(fila, propias[0])];
  });
}
