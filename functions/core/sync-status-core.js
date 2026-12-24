// @ts-check
/**
 * Estado de cada sincronización para el Panel de Control.
 *
 * Un solo documento (`app_config/sync_status`) con una entrada por
 * sincronización: cuándo corrió, cuándo salió bien por última vez, cuánto
 * tardó y un resumen corto. Lo puede leer cualquier usuario de la app, así que
 * no lleva datos de clientes ni correos.
 */

export const SYNC_STATUS_DOC = 'app_config/sync_status';

/**
 * @typedef {Object} ResultadoSync
 * @property {boolean} [ok] false = la corrida falló.
 * @property {number} [errores] errores parciales (la corrida siguió).
 * @property {string} [error]
 * @property {string} [detalle] resumen corto, sin datos de negocio.
 */

/**
 * Los mensajes de error pueden traer correos, CUIT o direcciones internas.
 * @param {unknown} texto
 */
export function limpiarTexto(texto) {
  return String(texto ?? '')
    .replace(/https?:\/\/\S+/g, '[url]')
    .replace(/[^\s@]+@[^\s@]+/g, '[correo]')
    .replace(/\d{7,}/g, '[número]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

/**
 * Corre una sincronización y anota cómo salió. Si falla al anotar, la
 * sincronización sigue igual; si falla la sincronización, el error se propaga.
 *
 * @param {{db: any, nombre: string, now?: () => number, log?: (m: string, x?: any) => void}} deps
 * @param {() => Promise<ResultadoSync | void>} correr
 */
export async function registrarCorrida(deps, correr) {
  const now = deps.now || Date.now;
  const inicio = now();
  /** @type {ResultadoSync} */
  let r = {};
  /** @type {unknown} */
  let excepcion = null;
  try {
    r = (await correr()) || {};
  } catch (e) {
    excepcion = e;
    r = { ok: false, error: /** @type {any} */ (e)?.message || String(e) };
  }
  const fin = now();
  const ok = r.ok !== false;
  /** @type {Record<string, any>} */
  const estado = {
    ultimaCorrida: new Date(fin).toISOString(),
    ok,
    duracionMs: fin - inicio,
    errores: Number(r.errores) || 0,
    error: ok ? null : limpiarTexto(r.error || 'error sin detalle'),
    detalle: limpiarTexto(r.detalle),
  };
  if (ok) estado.ultimaOk = estado.ultimaCorrida;
  try {
    await deps.db.doc(SYNC_STATUS_DOC).set({ syncs: { [deps.nombre]: estado } }, { merge: true });
  } catch (e) {
    (deps.log || console.warn)('[sync-status] no se pudo anotar', {
      nombre: deps.nombre,
      code: /** @type {any} */ (e)?.code || 'error',
    });
  }
  if (excepcion) throw excepcion;
  return r;
}
