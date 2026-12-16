// @ts-check
/**
 * Planner: órdenes de un mismo cliente que van en una sola factura. Comparten
 * `plannerGrupo` y en "Pendiente de facturar" se ven como una única tarjeta.
 * En SAP siguen separadas: si se factura una sola, sale del grupo a la vista y
 * la otra queda avisando con quién iba.
 */

import { computeColumn } from './compute-column.js';

const COLUMNA = 'ordenes';
const LISTO = 'listo_facturar';
const ENVIADO = 'enviado_facturar';

/** @param {any} p */
const numero = (p) => Number(String(p.orderNumber || '').replace(/\D/g, '')) || 0;
/** @param {any} p */
const cliente = (p) =>
  String(p.clientCardCode || p.cardCode || p.clientName || '')
    .trim()
    .toUpperCase();

/**
 * Órdenes que van en la misma tarjeta, incluida la propia.
 * @param {any} pedido
 * @param {Iterable<any>} todos
 * @returns {any[]}
 */
export function miembros(pedido, todos) {
  if (!pedido.plannerGrupo || computeColumn(pedido) !== COLUMNA) return [pedido];
  const juntas = [...todos].filter(
    (p) => p.plannerGrupo === pedido.plannerGrupo && computeColumn(p) === COLUMNA
  );
  return juntas.length ? juntas.sort((a, b) => numero(a) - numero(b)) : [pedido];
}

/**
 * Órdenes del grupo que ya no están en "Pendiente de facturar".
 * @param {any} pedido
 * @param {Iterable<any>} todos
 * @returns {any[]}
 */
export function afuera(pedido, todos) {
  if (!pedido.plannerGrupo) return [];
  return [...todos].filter(
    (p) => p.plannerGrupo === pedido.plannerGrupo && computeColumn(p) !== COLUMNA
  );
}

/**
 * Etapa de la tarjeta: cuenta como lista o enviada solo si lo están todas.
 * @param {any[]} juntas
 * @returns {string | null}
 */
export function etapa(juntas) {
  if (juntas.every((p) => p.plannerStage === ENVIADO)) return ENVIADO;
  if (juntas.every((p) => p.plannerStage === ENVIADO || p.plannerStage === LISTO)) return LISTO;
  return null;
}

/**
 * Si un filtro deja pasar una orden, entran también las que van con ella: el
 * total de la tarjeta tiene que ser el de la factura entera.
 * @param {any[]} visibles
 * @param {Iterable<any>} todos
 * @returns {any[]}
 */
export function completar(visibles, todos) {
  const lista = [...todos];
  return [...new Set(visibles.flatMap((p) => miembros(p, lista)))];
}

/**
 * Una entrada por tarjeta, en el orden recibido.
 * @param {any[]} pedidos
 * @returns {any[]}
 */
export function tarjetas(pedidos) {
  const vistas = new Set();
  return pedidos.flatMap((p) => {
    if (vistas.has(p)) return [];
    const juntas = miembros(p, pedidos);
    for (const j of juntas) vistas.add(j);
    if (juntas.length === 1) return [p];
    return [
      {
        ...juntas[0],
        plannerStage: etapa(juntas),
        lines: juntas.flatMap((j) => j.lines || []),
        _juntas: juntas,
      },
    ];
  });
}

/**
 * Otras tarjetas del mismo cliente que se pueden sumar a esta factura.
 * @param {any} pedido
 * @param {Iterable<any>} todos
 * @returns {any[][]}
 */
export function candidatas(pedido, todos) {
  const lista = [...todos];
  const propias = miembros(pedido, lista);
  if (!cliente(pedido) || computeColumn(pedido) !== COLUMNA || etapa(propias) === ENVIADO) {
    return [];
  }
  const otras = lista.filter(
    (p) => computeColumn(p) === COLUMNA && cliente(p) === cliente(pedido) && !propias.includes(p)
  );
  return tarjetas(otras)
    .map((t) => t._juntas || [t])
    .filter((juntas) => etapa(juntas) !== ENVIADO)
    .sort((a, b) => numero(a[0]) - numero(b[0]));
}

/**
 * Órdenes que pierden la marca al quitar una. Si queda una sola, ya no hay
 * con quién ir y también se libera.
 * @param {any} pedido
 * @param {Iterable<any>} todos
 * @returns {any[]}
 */
export function alQuitar(pedido, todos) {
  const resto = [...todos].filter(
    (p) => p.plannerGrupo === pedido.plannerGrupo && p.id !== pedido.id
  );
  return resto.length === 1 ? [pedido, ...resto] : [pedido];
}

if (typeof window !== 'undefined') {
  /** @type {any} */ (window).plannerGrupos = {
    miembros,
    afuera,
    etapa,
    completar,
    tarjetas,
    candidatas,
    alQuitar,
  };
}
