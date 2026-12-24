// @ts-check
/**
 * Depósitos de un SKU dentro del `warehouseBreakdown` del snapshot.
 *
 * El sync guarda la clave como viene de SAP, que tiene algunos códigos con
 * minúsculas; el resto del servidor trabaja en mayúsculas. Buscar directo daba
 * stock 0 para esos productos. Si conviven ambas claves gana la de mayúsculas.
 *
 * @param {Record<string, any> | null | undefined} breakdown
 * @param {unknown} sku
 * @returns {Record<string, number> | null}
 */
export function whsDeSku(breakdown, sku) {
  const skuUp = String(sku || '')
    .toUpperCase()
    .trim();
  if (!breakdown || typeof breakdown !== 'object' || !skuUp) return null;
  if (breakdown[skuUp]) return breakdown[skuUp];
  for (const key of Object.keys(breakdown)) {
    if (key.length >= skuUp.length && key.toUpperCase().trim() === skuUp) return breakdown[key];
  }
  return null;
}

/**
 * Códigos que SAP tiene con minúsculas: MAYÚSCULAS → código real. SAP distingue
 * mayúsculas, así que pedirle la versión en mayúsculas da "no existe". Si SAP
 * tiene las dos versiones gana la de mayúsculas y no se traduce.
 *
 * @param {Record<string, any> | null | undefined} stock campo `stock` de la foto de stock
 * @returns {Map<string, string>}
 */
export function codigosConMinusculas(stock) {
  /** @type {Map<string, string>} */
  const out = new Map();
  if (!stock || typeof stock !== 'object') return out;
  for (const key of Object.keys(stock)) {
    const real = key.trim();
    const up = real.toUpperCase();
    if (real !== up && !(up in stock)) out.set(up, real);
  }
  return out;
}
