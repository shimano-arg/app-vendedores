// @ts-check
/**
 * Guardar carga en lista de espera: entrada y renglones (puro, sin Firestore).
 *
 * `leerEntrada` valida y deja pasar solo los campos que arman las cargas.
 * `armarItems` junta la carga con las órdenes abiertas y aplica las decisiones:
 * queda un renglón por SKU con sus unidades asignadas + `qtyRenglon`.
 */
import { marcaVigente, skuDe, sueltasDe } from './backorder-carga.js';
import {
  buildAsigRefsForLine,
  dedupeLinesByCode,
  mergeLinesFromOrders,
  unionAsigRefsDedup,
} from './unificar-ordenes.js';

/**
 * @typedef {{ sku: string, x: number, y: number, e: number, q: number, n: number,
 *   qtyRenglon: number, quitarDePedidos: number, sinMarca?: boolean }} Decidida
 */

const MAX_ITEMS = 500;
const REQUEST_ID = /^[A-Za-z0-9_-]{8,80}$/;

export const CLIENTE_INVALIDO = 'El código del cliente no es válido.';
/**
 * ¿Sirve como id de documento? Firestore no acepta `/`, `.`, `..` ni `__x__`.
 * @param {unknown} codigo
 */
export const codigoClienteValido = (codigo) =>
  typeof codigo === 'string' &&
  codigo.trim() !== '' &&
  !codigo.includes('/') &&
  !/^(\.\.?|__.*__)$/.test(codigo.trim());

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
const CAMPOS_ENTREGA = [
  'transportistaNombre',
  'transportistaDireccion',
  'clienteDireccion',
  'sucursalDireccion',
  'retiroNombre',
  'retiroApellido',
  'retiroDni',
  'retiroPatente',
];
const MAX_TEXTO_ENTREGA = 500;
// Sin asigRefs ni origen: ninguna carga los manda, y aceptarlos dejaría pasar
// unidades como asignadas para saltear la pregunta.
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
  return {
    code: it.code.trim(),
    qty: it.qty,
    ...tomar(it, CAMPOS_ITEM, (v) => v === null || esSimple(v)),
  };
}

/**
 * Datos de entrega que arma la app, con largo acotado.
 * @param {any} cruda
 */
function leerEntrega(cruda) {
  const campos = tomar(cruda, CAMPOS_ENTREGA, (v) => typeof v === 'string');
  return Object.fromEntries(
    Object.entries(campos).map(([k, v]) => [k, v.slice(0, MAX_TEXTO_ENTREGA)])
  );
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
  // Vacío es un cliente todavía sin alta: se guarda, y no se usa como id.
  const crudo = cruda.clientCardCode ?? '';
  const cardCode = typeof crudo === 'string' ? crudo.trim() : null;
  if (cardCode === null || (cardCode && !codigoClienteValido(cardCode))) {
    return mal(CLIENTE_INVALIDO);
  }

  const orden = tomar(cruda, CAMPOS_ORDEN, esSimple);
  orden.clientCardCode = cardCode;
  if (typeof orden.observaciones === 'string') {
    orden.observaciones = orden.observaciones.slice(0, 1000);
  }
  if (cruda.fromBorrador === true) orden.fromBorrador = true;
  if (cruda.deliveryDetails && typeof cruda.deliveryDetails === 'object') {
    orden.deliveryDetails = leerEntrega(cruda.deliveryDetails);
  }
  return {
    ok: true,
    requestId,
    cardCode,
    orden,
    items: dedupeLinesByCode(crudos.map(leerItem)).lines,
    sourceLabel:
      typeof sourceLabel === 'string' && sourceLabel ? sourceLabel.slice(0, 60) : 'creacion_manual',
    decisiones: lista(decisiones),
    otros: lista(otros),
    unificarCon: payload.unificarCon,
    excluirPedidoId: payload.excluirPedidoId,
  };
}

/**
 * Renglón con sus `asigRefs`. Si lo asignado figura solo en `pedidosOrigenes`,
 * las toma de ahí (igual que "Pasar a Pendientes").
 * @param {any} it
 * @param {any} orden
 * @returns {any}
 */
function conRefs(it, orden) {
  if (lista(it.asigRefs).length) return it;
  const asigRefs = buildAsigRefsForLine(skuDe(it), orden.pedidosOrigenes);
  return asigRefs.length ? { ...it, origen: 'stock-asignado', asigRefs } : it;
}

/**
 * Renglones de una orden en espera, para calcular.
 * @param {any} orden
 * @returns {any[]}
 */
export function itemsDeEspera(orden) {
  return lista(orden?.items)
    .filter(Boolean)
    .map((it) => conRefs(it, orden));
}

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
 * @param {any} [marca] sin marca, la confirmación vuelve a preguntar
 */
function conCantidad(fila, qty, marca) {
  const out = { ...fila, qty };
  if ('qtyOpen' in fila) out.qtyOpen = qty;
  delete out.boCarga;
  if (marca) out.boCarga = marca;
  return out;
}

/**
 * Renglón con las unidades asignadas de sus fuentes + `sueltas`.
 * @param {any} fila renglón unificado
 * @param {any[]} fuentes renglones de ese SKU antes de unificar
 * @param {number} sueltas
 * @param {any} marca
 * @returns {any}
 */
function componer(fila, fuentes, sueltas, marca) {
  /** @type {any[]} */
  const refs = fuentes.reduce((acc, it) => unionAsigRefsDedup(acc, lista(it.asigRefs)), []);
  // La misma ref puede venir en dos fuentes: no contarla dos veces.
  const asignadas = Math.min(
    fuentes.reduce((s, it) => s + num(it.qty) - sueltasDe(it), 0),
    refs.reduce((s, r) => s + num(r.qtyAsignada), 0)
  );
  const { asigRefs, origen, ...resto } = conCantidad(fila, asignadas + sueltas, marca);
  return asignadas > 0
    ? { ...resto, origen: 'stock-asignado', asigRefs: recortarRefs(refs, asignadas) }
    : resto;
}

/**
 * Renglón sin decisión. Si viene de una sola fuente queda intacto. Si se suman
 * varias y todas las sueltas traen marca vigente, se combinan las decisiones;
 * si no, se suma y queda sin marca.
 * @param {any} fila
 * @param {any[]} fuentes
 * @param {string} requestId
 * @returns {any}
 */
function filaSinDecidir(fila, fuentes, requestId) {
  if (fuentes.length <= 1) return fila;
  const marcas = fuentes.filter((it) => sueltasDe(it) > 0).map(marcaVigente);
  if (!marcas.length || marcas.includes(null)) return conCantidad(fila, fila.qty);
  /** @param {'e'|'n'|'q'} k */
  const suma = (k) => marcas.reduce((s, m) => s + num(m?.[k]), 0);
  const [e, n, q] = [suma('e'), suma('n'), suma('q')];
  const qty = Math.max(e, n);
  return componer(fila, fuentes, qty, { v: 1, e, n, q, qty, requestId });
}

/**
 * Renglones finales de la orden, uno por SKU.
 * @param {{ abiertas: any[], nuevos: any[], decididas: Decidida[], requestId: string }} a
 *   `abiertas[0]` es la orden que se conserva; el resto se absorbe.
 * @returns {any[]}
 */
export function armarItems({ abiertas, nuevos, decididas, requestId }) {
  const [target, ...otras] = abiertas;
  /** @type {any[]} */
  const filas = target
    ? mergeLinesFromOrders(lista(target.items), [
        { orderNumber: 0, lines: nuevos },
        ...otras.map((o) => ({ orderNumber: num(o.orderNumber), lines: lista(o.items) })),
      ]).mergedLines
    : nuevos;

  /** @type {Map<string, { it: any, orden: any }[]>} */
  const fuentes = new Map();
  for (const orden of [...abiertas, { items: nuevos }]) {
    for (const it of lista(orden.items).filter(Boolean)) {
      fuentes.set(skuDe(it), [...(fuentes.get(skuDe(it)) || []), { it, orden }]);
    }
  }
  const porSku = new Map(decididas.map((d) => [d.sku, d]));
  return filas.flatMap((fila) => {
    const propias = fuentes.get(skuDe(fila)) || [];
    const d = porSku.get(skuDe(fila));
    const calculadas = propias.map(({ it, orden }) => conRefs(it, orden));
    // Un SKU de "otros" que acá solo tiene asignadas no espera nada suelto.
    if (!d || (d.y === 0 && !calculadas.some((it) => sueltasDe(it) > 0))) {
      // Sin decisión se usan los renglones como están guardados.
      const guardadas = propias.map(({ it }) => it);
      return [filaSinDecidir(fila, guardadas, requestId)];
    }
    const { e, n, q, qtyRenglon, sinMarca } = d;
    const marca = sinMarca ? null : { v: 1, e, n, q, qty: qtyRenglon, requestId };
    const out = componer(fila, calculadas, qtyRenglon, marca);
    return out.qty > 0 ? [out] : [];
  });
}
