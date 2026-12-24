// @ts-check
/**
 * Clientes de SAP → app, automático. Pide a SAP solo los clientes modificados
 * desde ayer y escribe solo los que cambiaron desde la última vez.
 *
 * Antes esto corría dentro de la sincronización de stock, traía todos los
 * clientes en cada vuelta y SAP la rechazaba (la cookie iba sin nombre).
 * Comparte el lock con el botón "Sincronizar con SAP": dos corridas a la vez
 * podrían crear el mismo cliente dos veces.
 */

import { acquireBpSyncLock, releaseBpSyncLock } from './bp-sync-lock.js';
import { formatFetchError } from './fetch-error-format.js';
import { acquireSession, releaseSession } from './sap-sl-session.js';
import { syncBpPesca } from './sync-bp-pesca-core.js';

export const CLIENTES_STATE_DOC = 'app_config/sync_clientes_state';
const DIA_MS = 24 * 60 * 60 * 1000;
/** Primera corrida, sin registro previo. */
const DIAS_INICIALES = 7;

/** @param {number} ms */
function fechaArgentina(ms) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
  }).format(new Date(ms));
}

/**
 * Ayer, o antes si la última corrida buena es más vieja (no se pierde nada si
 * la función estuvo caída).
 *
 * @param {number} ahoraMs
 * @param {unknown} ultimaOkMs
 */
export function calcularDesde(ahoraMs, ultimaOkMs) {
  const ultima = Number(ultimaOkMs) || ahoraMs - (DIAS_INICIALES - 1) * DIA_MS;
  return fechaArgentina(Math.min(ahoraMs, ultima) - DIA_MS);
}

/**
 * @param {{
 *   fbDb: any, FieldValue: any, sapConfig: any,
 *   now?: () => number,
 *   log?: (m: string, x?: any) => void,
 *   acquireSession?: typeof acquireSession,
 *   releaseSession?: typeof releaseSession,
 *   syncBpPesca?: typeof syncBpPesca,
 * }} deps
 * @returns {Promise<{ok: boolean, omitida?: boolean, error?: string, nuevos: number, confirmados: number, actualizados: number, revisados: number}>}
 */
export async function syncClientesAuto(deps) {
  const now = deps.now || Date.now;
  const log = deps.log || (() => {});
  const adquirir = deps.acquireSession || acquireSession;
  const liberar = deps.releaseSession || releaseSession;
  const sincronizar = deps.syncBpPesca || syncBpPesca;
  const cero = { nuevos: 0, confirmados: 0, actualizados: 0, revisados: 0 };

  const inicio = now();
  const lock = await acquireBpSyncLock(deps.fbDb, { owner: 'automatica', nowMs: inicio });
  if (!lock.acquired) return { ok: true, omitida: true, ...cero };

  /** @type {any} */
  let sess = null;
  let sesionOk = true;
  try {
    const stateRef = deps.fbDb.doc(CLIENTES_STATE_DOC);
    const snap = await stateRef.get();
    const ultimaOkMs = (snap.exists ? snap.data() || {} : {}).ultimaOkMs;

    sess = await adquirir(deps.sapConfig);
    const r = await sincronizar({
      fbDb: deps.fbDb,
      FieldValue: deps.FieldValue,
      sapConfig: deps.sapConfig,
      cookie: `B1SESSION=${sess.cookie}`,
      forceWrite: true,
      desde: calcularDesde(inicio, ultimaOkMs),
      // El detalle por fila lleva nombres de clientes: no va al registro.
      log: () => {},
    });
    const error = r.error || r.fetchError;
    if (!r.ok || error) {
      sesionOk = false;
      return { ok: false, error: String(error || 'sync fallo'), ...cero };
    }
    // Una escritura por día alcanza: `desde` trabaja con fechas.
    if (!ultimaOkMs || fechaArgentina(ultimaOkMs) !== fechaArgentina(inicio)) {
      await stateRef.set({ ultimaOkMs: inicio });
    }
    const st = r.stats || {};
    return {
      ok: true,
      nuevos: st.created || 0,
      confirmados: st.updated_prov_to_conf || 0,
      actualizados: st.updated_existing || 0,
      revisados: r.revisados || 0,
    };
  } catch (e) {
    sesionOk = false;
    return { ok: false, error: formatFetchError(e), ...cero };
  } finally {
    if (sess) liberar(sess, sesionOk);
    try {
      await releaseBpSyncLock(deps.fbDb, /** @type {string} */ (lock.lockId));
    } catch (_e) {
      log('[clientes-auto] no se pudo liberar el lock; vence solo');
    }
  }
}
