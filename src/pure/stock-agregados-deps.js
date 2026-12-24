// @ts-check
/**
 * Totales de reservas por SKU calculados por el servidor.
 *
 * El rol vendedor solo puede cargar los pedidos de sus clientes, así que no ve
 * las reservas de los demás vendedores. Para ese rol, toda cuenta de stock
 * libre tiene que pasar estos totales a getStockBreakdown.
 */

export const AGREGADOS_MAX_EDAD_MS = 15 * 60 * 1000;

/**
 * @param {string | null | undefined} role
 * @returns {boolean} true si el rol no carga los pedidos de todos.
 */
export function isVistaParcial(role) {
  return role === 'vendedor';
}

/**
 * @param {{
 *   vistaParcial: boolean,
 *   active: boolean,
 *   asignadasBySku?: Record<string, number> | null,
 *   confirmadasBySku?: Record<string, number> | null,
 * }} p
 */
export function buildAgregadosDeps(p) {
  const asig = p.asignadasBySku || {};
  const conf = p.confirmadasBySku || {};
  // Con vista parcial, un total vencido es mejor que ignorar las reservas
  // ajenas: la pantalla avisa la edad con reservasDesactualizadas().
  const hayTotales = !!(p.asignadasBySku && p.confirmadasBySku);
  /** @param {Record<string, number>} m @param {string} sku */
  const leer = (m, sku) =>
    Number(
      m[
        String(sku || '')
          .trim()
          .toUpperCase()
      ]
    ) || 0;
  return {
    snapshotAgregados: p.active === true || (p.vistaParcial === true && hayTotales),
    getAsignadaBySku: (/** @type {string} */ sku) => leer(asig, sku),
    getConfirmadaBySku: (/** @type {string} */ sku) => leer(conf, sku),
  };
}

/**
 * @param {{vistaParcial: boolean, active: boolean, updatedAtMs: number | null | undefined, nowMs: number}} p
 * @returns {boolean} true si hay que avisar que las reservas pueden no estar al día.
 */
export function reservasDesactualizadas(p) {
  if (!p.vistaParcial) return false;
  if (!p.active || !p.updatedAtMs) return true;
  return p.nowMs - p.updatedAtMs > AGREGADOS_MAX_EDAD_MS;
}
