// @ts-check
/**
 * Horario de trabajo para los procesos programados (mejora de velocidad 7).
 *
 * En horario los procesos corren como siempre. De noche y los domingos corren
 * menos seguido: cada `cadaMinFuera` minutos, contando desde su última corrida
 * real (no desde el minuto del reloj, porque Cloud Scheduler no dispara justo
 * en el minuto exacto). Una corrida omitida no se anota en el Panel de Control.
 *
 * Interruptor: `app_config/feature_flags.horario_habil_disabled = true` vuelve
 * a correr todo como antes, sin publicar nada.
 *
 * Copia para el navegador (solo el horario): src/pure/horario-habil.js.
 */

/** De 8 a 20, de lunes (1) a sábado (6). Argentina es UTC-3 todo el año. */
export const HORARIO_HABIL = Object.freeze({ desde: 8, hasta: 20, dias: [1, 2, 3, 4, 5, 6] });

/**
 * @param {number} nowMs
 * @param {{desde: number, hasta: number, dias: ReadonlyArray<number>}} [h]
 */
export function esHorarioHabil(nowMs, h = HORARIO_HABIL) {
  const d = new Date(nowMs - 3 * 3600 * 1000);
  const hora = d.getUTCHours();
  return h.dias.includes(d.getUTCDay()) && hora >= h.desde && hora < h.hasta;
}

/**
 * @param {number} nowMs
 * @param {number | null} ultimaCorridaMs
 * @param {number} cadaMinFuera
 * @param {{desactivado?: boolean}} [opts]
 */
export function debeCorrer(nowMs, ultimaCorridaMs, cadaMinFuera, opts = {}) {
  if (opts.desactivado) return true;
  if (esHorarioHabil(nowMs)) return true;
  if (!ultimaCorridaMs || !Number.isFinite(ultimaCorridaMs)) return true;
  // Un minuto de margen: el disparo puede llegar unos segundos antes.
  return nowMs - ultimaCorridaMs >= (cadaMinFuera - 1) * 60 * 1000;
}

/**
 * Última corrida real anotada en el Panel de Control
 * (functions/core/sync-status-core.js la escribe al terminar cada corrida).
 * @param {any} db
 * @param {string} clave
 * @returns {Promise<string | null>}
 */
export async function leerUltimaCorridaReal(db, clave) {
  const snap = await db.doc('app_config/sync_status').get();
  return snap.data()?.syncs?.[clave]?.ultimaCorrida || null;
}

/**
 * Envuelve una función programada: fuera de horario, si corrió hace poco,
 * termina sin hacer nada. Ante cualquier error al decidir, corre como hoy.
 *
 * @template T
 * @param {{
 *   getDb: () => any,
 *   clave: string,
 *   cadaMinFuera: number,
 *   now?: () => number,
 *   leerUltima?: (db: any) => Promise<string | null>,
 *   log?: (m: string, x?: any) => void,
 * }} cfg
 * @param {() => Promise<T>} handler
 * @returns {() => Promise<T | {omitida: true}>}
 */
export function conHorario(cfg, handler) {
  return async () => {
    const nowMs = (cfg.now || Date.now)();
    let correr = true;
    if (!esHorarioHabil(nowMs)) {
      try {
        const db = cfg.getDb();
        const [flagsSnap, ultima] = await Promise.all([
          db.doc('app_config/feature_flags').get(),
          cfg.leerUltima ? cfg.leerUltima(db) : leerUltimaCorridaReal(db, cfg.clave),
        ]);
        const desactivado = flagsSnap.data()?.horario_habil_disabled === true;
        correr = debeCorrer(nowMs, ultima ? Date.parse(ultima) : null, cfg.cadaMinFuera, {
          desactivado,
        });
      } catch (e) {
        (cfg.log || console.warn)('[horario-habil] no se pudo decidir, corre igual', {
          clave: cfg.clave,
          error: /** @type {any} */ (e)?.message || String(e),
        });
        correr = true;
      }
    }
    if (!correr) return { omitida: true };
    return handler();
  };
}
