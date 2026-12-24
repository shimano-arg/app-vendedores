// @ts-check
/**
 * Horario de trabajo de los procesos programados, para el Panel de Control.
 * Copia de functions/core/horario-habil.js (el servidor decide si corre; acá
 * solo se usa para saber qué frecuencia esperar). Un test compara las dos.
 */

/** De 8 a 20, de lunes (1) a sábado (6). Argentina es UTC-3 todo el año. */
export const HORARIO_HABIL = Object.freeze({ desde: 8, hasta: 20, dias: [1, 2, 3, 4, 5, 6] });

/** @param {number} nowMs */
export function esHorarioHabil(nowMs) {
  const d = new Date(nowMs - 3 * 3600 * 1000);
  const hora = d.getUTCHours();
  return (
    HORARIO_HABIL.dias.includes(d.getUTCDay()) &&
    hora >= HORARIO_HABIL.desde &&
    hora < HORARIO_HABIL.hasta
  );
}
