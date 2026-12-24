// @ts-check
/**
 * Búsqueda del modal Reparto: si el texto coincide con un cliente, la tarjeta
 * muestra solo a ese cliente. Si coincide con el SKU, se buscó el producto y
 * se muestran todos.
 *
 * @param {string | null | undefined} sku
 * @param {Array<any>} clientes
 * @param {string | null | undefined} busqueda
 * @returns {(cliente: any) => boolean} true si la fila va visible.
 */
export function filtroClientesReparto(sku, clientes, busqueda) {
  const q = String(busqueda || '')
    .trim()
    .toLowerCase();
  const todos = () => true;
  if (
    !q ||
    String(sku || '')
      .toLowerCase()
      .includes(q)
  )
    return todos;
  const coincide = (/** @type {any} */ c) =>
    String((c && c.clientName) || '')
      .toLowerCase()
      .includes(q);
  return (clientes || []).some(coincide) ? coincide : todos;
}
