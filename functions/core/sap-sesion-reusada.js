// @ts-check
/**
 * Una sesión de SAP guardada por proceso (mejora de velocidad 4).
 *
 * Para la consulta rápida del Planner (cada minuto en horario) y las lecturas
 * de sapProxy: en vez de Login + consulta + Logout en cada vuelta, se guarda
 * una sola sesión por proceso y se reusa mientras la instancia siga viva.
 *
 * Es aparte del pool de sap-sl-session.js a propósito: ese lo usan la
 * confirmación de pedidos y el stock en vivo, y queda igual.
 *
 * - Guarda la cookie completa (B1SESSION y ROUTEID), como sapLogin.
 * - Una sola por proceso: si está en uso (dos llamadas a la vez en la misma
 *   instancia), la segunda abre una aparte y la cierra al terminar, como hoy.
 *   Así nunca se espera turno y no se suma más de una sesión guardada.
 * - Vence a los 25 minutos de abierta (SAP la cierra a los 30 sin uso).
 * - Devuelta con error: se descarta y se cierra; la próxima abre otra.
 *
 * Interruptor: `app_config/feature_flags.sap_session_pool_disabled = true`
 * (lo leen los llamadores en functions/index.js) vuelve a login por llamada.
 */

import { sapLogin, sapLogout } from './sap-sl-client.js';

export const SESION_TTL_MS = 25 * 60 * 1000;

/** @typedef {{cookie: string, creada: number, enUso: boolean}} Guardada */
/** @typedef {{cookie: string, nueva: boolean, _ref: Guardada | null}} SesionTomada */
/** @typedef {{fetch: typeof fetch, sapConfig: {url: string, companyDB: string, userName: string, password: string}, log?: (m: string, x?: any) => void}} DepsSap */

/** @returns {Map<string, Guardada>} */
function guardadas() {
  const g = /** @type {any} */ (globalThis);
  if (!g.__sapSesionesReusadas) g.__sapSesionesReusadas = new Map();
  return g.__sapSesionesReusadas;
}

/**
 * @param {string} nombre un nombre por proceso ('planner', 'sapProxyLectura').
 * @param {{now?: () => number}} [opts]
 */
export function sesionReusada(nombre, opts = {}) {
  const now = opts.now || Date.now;
  return {
    /**
     * @param {DepsSap} deps
     * @returns {Promise<SesionTomada>}
     */
    async tomar(deps) {
      const g = guardadas();
      const actual = g.get(nombre);
      if (actual && !actual.enUso && now() - actual.creada < SESION_TTL_MS) {
        actual.enUso = true;
        return { cookie: actual.cookie, nueva: false, _ref: actual };
      }
      const { cookie } = await sapLogin(/** @type {any} */ (deps));
      if (actual?.enUso) return { cookie, nueva: true, _ref: null };
      if (actual) {
        g.delete(nombre);
        await sapLogout({ cookie: actual.cookie }, /** @type {any} */ (deps));
      }
      /** @type {Guardada} */
      const nueva = { cookie, creada: now(), enUso: true };
      g.set(nombre, nueva);
      return { cookie, nueva: true, _ref: nueva };
    },

    /**
     * @param {SesionTomada} sesion
     * @param {boolean} ok false si SAP respondió 401 o hubo errores: se descarta.
     * @param {DepsSap} deps
     */
    async devolver(sesion, ok, deps) {
      if (!sesion._ref) {
        await sapLogout(sesion, /** @type {any} */ (deps));
        return;
      }
      if (ok) {
        sesion._ref.enUso = false;
        return;
      }
      const g = guardadas();
      if (g.get(nombre) === sesion._ref) g.delete(nombre);
      await sapLogout(sesion, /** @type {any} */ (deps));
    },
  };
}

/** Para tests. */
export function _resetSesionesReusadas() {
  /** @type {any} */ (globalThis).__sapSesionesReusadas = undefined;
}
