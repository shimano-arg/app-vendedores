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
