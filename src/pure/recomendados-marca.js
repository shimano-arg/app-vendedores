// @ts-check
const normal = (/** @type {unknown} */ s) =>
  String(s ?? '')
    .trim()
    .toUpperCase();

/**
 * Artículos que vinieron recomendados y siguen en la orden (`items`) o pedido (`lines`).
 * @param {any} doc
 * @returns {Set<string>}
 */
export function skusRecomendados(doc) {
  const hay = new Set(
    (doc?.items || doc?.lines || []).map((/** @type {any} */ l) => normal(l.code))
  );
  const marcados = (doc?.recomendados || []).map((/** @type {any} */ m) => normal(m.sku));
  return new Set(marcados.filter((/** @type {string} */ s) => hay.has(s)));
}
