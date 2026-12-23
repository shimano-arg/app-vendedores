// @ts-check
/**
 * Depósito NUR: avisa por mail si la planilla deja de leerse más de una hora
 * de trabajo. Corre aparte de la lectura para avisar aunque esa no corra.
 * Un solo mail por corte.
 */
import { esHorarioHabil } from './horario-habil.js';

/** Planilla, cuenta de lectura y a quién avisar. Cerrado al navegador. */
export const CONFIG = 'remitos_nur/_config';
export const AVISO = 'remitos_nur/_aviso';
const MAX_MIN = 60;
const MINUTO = 60000;

/** ¿Pasaron más de MAX_MIN minutos de trabajo? @param {number} desde @param {number} hasta */
function pasoElLimite(desde, hasta) {
  let minutos = 0;
  for (let t = desde; t < hasta && minutos <= MAX_MIN; t += MINUTO) {
    if (esHorarioHabil(t)) minutos++;
  }
  return minutos > MAX_MIN;
}

/**
 * @param {{db: any, enviar: (mail: {to: string[], subject: string, text: string}) => Promise<any>, now?: () => number}} deps
 * @returns {Promise<{aviso: boolean, motivo: string}>}
 */
export async function vigilarDeposito({ db, enviar, now = Date.now }) {
  const ahora = now();
  const [flagsSnap, avisoSnap] = await Promise.all([
    db.doc('app_config/feature_flags').get(),
    db.doc(AVISO).get(),
  ]);
  const previo = avisoSnap.data() || {};
  if (flagsSnap.data()?.deposito_nur_lectura_enabled !== true) {
    // Se anota para que, al volver a prenderla, no cuente el tiempo apagada.
    if (!previo.apagada) await db.doc(AVISO).set({ apagada: true });
    return { aviso: false, motivo: 'apagado' };
  }
  if (!esHorarioHabil(ahora)) return { aviso: false, motivo: 'fuera de horario' };
  const [estadoSnap, configSnap] = await Promise.all([
    db.doc('app_config/sync_status').get(),
    db.doc(CONFIG).get(),
  ]);
  const estado = estadoSnap.data()?.syncs?.depositoNur || {};
  if (previo.apagada || (!estado.ultimaOk && !previo.prendidaEl)) {
    await db.doc(AVISO).set({ prendidaEl: new Date(ahora).toISOString() });
    return { aviso: false, motivo: 'recién prendida' };
  }
  // Las dos son horas ISO: la mayor es la más nueva.
  const desde = [estado.ultimaOk, previo.prendidaEl].filter(Boolean).sort().reverse()[0];
  if (previo.corteDesde === desde) return { aviso: false, motivo: 'ya avisado' };
  if (!pasoElLimite(Date.parse(desde), ahora)) return { aviso: false, motivo: 'al día' };
  const to = configSnap.data()?.avisarA;
  if (!Array.isArray(to) || !to.length) return { aviso: false, motivo: 'sin destinatario' };
  const cuando = new Date(desde).toLocaleString('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires',
    dateStyle: 'short',
    timeStyle: 'short',
  });
  await enviar({
    to,
    subject: 'App Vendedores: no se puede leer la planilla de NUR',
    text:
      `La columna Depósito del Planner no se actualiza desde el ${cuando}.\n\n` +
      `Último error: ${estado.error || 'sin detalle, la lectura no está corriendo'}.\n\n` +
      'Los pedidos quedan con el último estado conocido. Este aviso se manda una sola vez por corte.',
  });
  await db.doc(AVISO).set({ ...previo, corteDesde: desde });
  return { aviso: true, motivo: 'corte' };
}
