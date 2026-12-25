// @ts-check
/**
 * Índice de pedidos por artículo, para no recorrer todos los pedidos por cada
 * SKU. No decide qué reserva stock: devuelve los mismos pedidos y órdenes, con
 * solo las líneas del SKU, para pasárselos a `getStockPorCliente`.
 *
 * Armarlo de nuevo en cada cálculo: no se entera de cambios posteriores.
 */

/**
 * @param {any[] | null | undefined} docs
 * @param {'lines' | 'items'} campo
 * @returns {Map<string, any[]>}
 */
function agrupar(docs, campo) {
  /** @type {Map<string, any[]>} */
  const porSku = new Map();
  for (const doc of Array.isArray(docs) ? docs : []) {
    const filas = doc && Array.isArray(doc[campo]) ? doc[campo] : [];
    /** @type {Map<string, any[]>} */
    const propias = new Map();
    filas.forEach((/** @type {any} */ fila, /** @type {number} */ i) => {
      if (!fila?.code) return;
      const sku = String(fila.code).toUpperCase();
      let lista = propias.get(sku);
      if (!lista) {
        lista = [];
        propias.set(sku, lista);
      }
      // Misma posición que en el pedido: el desglose informa el número de línea.
      lista[i] = fila;
    });
    for (const [sku, lista] of propias) {
      const reducido = { ...doc, [campo]: lista };
      const grupo = porSku.get(sku);
      if (grupo) grupo.push(reducido);
      else porSku.set(sku, [reducido]);
    }
  }
  return porSku;
}

/**
 * @param {any[] | null | undefined} pedidos
 * @param {any[] | null | undefined} waitlistEntries
 * @returns {(sku: string) => {pedidos: any[], waitlistEntries: any[]}}
 */
export function indexarPorSku(pedidos, waitlistEntries) {
  const deAbiertos = agrupar(
    Array.isArray(pedidos) ? pedidos.filter((p) => p && !p.closedAt) : [],
    'lines'
  );
  const deEspera = agrupar(waitlistEntries, 'items');
  return (sku) => {
    const k = String(sku || '').toUpperCase();
    return { pedidos: deAbiertos.get(k) || [], waitlistEntries: deEspera.get(k) || [] };
  };
}
