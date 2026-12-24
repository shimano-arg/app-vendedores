// @ts-check
/**
 * Normaliza las claves de SKU que vienen dentro de warehouseBreakdown.
 *
 * SAP/Firestore han emitido el mismo SKU con diferencias de mayúsculas y la
 * UI legacy consulta el mapa por una clave uppercase. No se suman entradas
 * duplicadas: se conserva el primer registro normalizado para no inventar
 * stock al corregir una diferencia de casing.
 */

/**
 * @param {any} input
 * @returns {Record<string, Record<string, number>>}
 */
export function normalizeWarehouseBreakdown(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  /** @type {Record<string, Record<string, number>>} */
  const out = {};
  for (const [skuRaw, warehousesRaw] of Object.entries(input)) {
    const sku = String(skuRaw || '')
      .trim()
      .toUpperCase();
    if (!sku || out[sku]) continue;
    if (!warehousesRaw || typeof warehousesRaw !== 'object' || Array.isArray(warehousesRaw))
      continue;
    /** @type {Record<string, number>} */
    const warehouses = {};
    for (const [warehouse, qtyRaw] of Object.entries(warehousesRaw)) {
      const qty = Number(qtyRaw);
      if (Number.isFinite(qty)) warehouses[String(warehouse)] = qty;
    }
    out[sku] = warehouses;
  }
  return out;
}

/**
 * @param {any} input
 * @param {string} sku
 * @returns {Record<string, number>|null}
 */
export function lookupWarehouseBreakdown(input, sku) {
  const normalized = normalizeWarehouseBreakdown(input);
  const key = String(sku || '')
    .trim()
    .toUpperCase();
  return key && normalized[key] ? normalized[key] : null;
}
