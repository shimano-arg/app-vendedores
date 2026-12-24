// @ts-check
/**
 * Pedidos recomendados: quién ve la sección.
 *
 * Espejo exacto en functions/core/recomendados-acceso.js: la app lo usa para mostrar
 * el botón y el servidor para responder.
 */

/**
 * Con el interruptor prendido la ven admin y gerente, y los vendedores e
 * internos que figuren en `pilotos`. `['*']` la abre para todos.
 * @param {{ flags: any, config: any, rol: unknown, vendedor: unknown }} x
 * @returns {boolean}
 */
export function puedeVerRecomendados({ flags, config, rol, vendedor }) {
  if (flags?.pedidos_recomendados_enabled !== true) return false;
  const r = String(rol || '').toLowerCase();
  if (r === 'admin' || r === 'gerente') return true;
  if (r !== 'vendedor' && r !== 'interno') return false;
  const pilotos = Array.isArray(config?.pilotos) ? config.pilotos : [];
  if (pilotos.includes('*')) return true;
  const clave = (/** @type {unknown} */ v) =>
    String(v || '')
      .trim()
      .toUpperCase();
  return clave(vendedor) !== '' && pilotos.map(clave).includes(clave(vendedor));
}
