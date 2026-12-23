// @ts-check
/**
 * Depósito NUR: en qué estado está cada remito y si sigue en el depósito.
 *
 * Ojo: "DESPACHADO" en SETUP significa listo para que lo retire el
 * transportista, no que salió. Salió recién cuando hay fecha de despacho.
 */

/** @typedef {'entregado'|'despachado'|'listo_retirar'|'preparado'|'pendiente'} Estado */
/**
 * @typedef {Object} Salida
 * @property {Estado | null} estado
 * @property {string | null} recibidoEl
 * @property {string | null} despachadoEl
 * @property {string | null} entregadoEl
 */
/**
 * @typedef {Object} Remito
 * @property {string} remito
 * @property {Salida | null} salida
 * @property {Salida | null} segundaSalida
 */
/** @typedef {Salida & {remito: string, pendiente: boolean}} ResumenRemito */

/** @type {Record<string, Estado>} */
const SETUP = { DESPACHADO: 'listo_retirar', PREPARADO: 'preparado', PENDIENTE: 'pendiente' };

/** Del más atrasado al más avanzado. */
const AVANCE = [null, 'pendiente', 'preparado', 'listo_retirar', 'despachado', 'entregado'];

/**
 * @param {{setup?: unknown, despachadoEl?: string | null, entregadoEl?: string | null}} fila
 * @returns {{estado: Estado | null, desconocido?: string}}
 */
export function estadoDe({ setup, despachadoEl, entregadoEl }) {
  if (entregadoEl) return { estado: 'entregado' };
  if (despachadoEl) return { estado: 'despachado' };
  const texto = String(setup ?? '')
    .trim()
    .toUpperCase();
  if (!texto) return { estado: null };
  const estado = SETUP[texto] || null;
  return estado ? { estado } : { estado: null, desconocido: texto.slice(0, 40) };
}

/** @param {Salida} s */
const sinSalir = (s) => !s.despachadoEl && !s.entregadoEl;

/** @param {Remito} r @returns {Salida[]} */
const salidasDe = (r) => /** @type {Salida[]} */ ([r.salida, r.segundaSalida].filter(Boolean));

/** ¿Queda algo de este remito sin salir del depósito? @param {Remito} r */
export function estaPendiente(r) {
  return salidasDe(r).some(sinSalir);
}

/**
 * Lo que se guarda en el pedido: una entrada por remito, con su salida más
 * atrasada.
 * @param {Remito[]} remitos
 * @returns {ResumenRemito[]}
 */
export function resumenPedido(remitos) {
  return remitos
    .filter((r) => salidasDe(r).length > 0)
    .map((r) => {
      const [s] = salidasDe(r).sort((a, b) => AVANCE.indexOf(a.estado) - AVANCE.indexOf(b.estado));
      return {
        remito: r.remito,
        estado: s.estado,
        recibidoEl: s.recibidoEl,
        despachadoEl: s.despachadoEl,
        entregadoEl: s.entregadoEl,
        pendiente: estaPendiente(r),
      };
    })
    .sort((a, b) => Number(a.remito) - Number(b.remito));
}
