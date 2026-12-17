// @ts-check
/**
 * Marca "Recomendado": qué artículos de una orden salieron de Pedidos
 * recomendados. Va a nivel de la orden (`recomendados`), como
 * `pedidosOrigenes`, para que editar los renglones no la borre.
 * La escribe solo el servidor; la app la muestra (src/pure/recomendados-marca.js).
 */

/** @typedef {{ recId: string, sku: string, qty: number, at: string }} Marca */

/**
 * Junta las marcas de varias órdenes sin repetir (recomendación, artículo).
 * @param {any[]} docs
 * @returns {{ recomendados?: Marca[] }} vacío si ninguna tiene marca
 */
export function unirRecomendados(docs) {
  /** @type {Map<string, Marca>} */
  const porClave = new Map();
  for (const m of docs.flatMap((d) => (Array.isArray(d?.recomendados) ? d.recomendados : []))) {
    const clave = `${m?.recId}|${String(m?.sku).trim().toUpperCase()}`;
    if (m?.sku && !porClave.has(clave)) porClave.set(clave, m);
  }
  return porClave.size ? { recomendados: [...porClave.values()] } : {};
}
