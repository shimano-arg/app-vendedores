/**
 * R24 P11.H — ASIG TTL rule (migra `expireAsigLinesTTLCF` legacy).
 *
 * Contexto legacy (ver `functions/core/asig-ttl-core.js` v1274, 2026-10-14):
 *   Mariano decidio dos TTLs sobre `stock_asignado` con proposito distinto.
 *
 *   1. RESERVA_TTL_DAYS = 7
 *      - Soft TTL sobre `asig_at` (= `assigned_at` en PG moderno).
 *      - Al cruzarse, la linea sigue viva (state='activo') pero NO bloquea
 *        stock libre en los calculos `getStockLibre(sku)`.
 *      - Legacy lo aplica en `src/pure/stock-realmente-disponible.js`.
 *      - UI: linea visible como "demanda viva (ghost ASIG)".
 *
 *   2. TTL_DAYS = 60
 *      - Hard TTL. Daily worker (03:00 ART) marca state='expired',
 *        expired_at=NOW(), qty_asignada=0.
 *      - Legacy loguea a Firestore `asig_ttl_log/{isoTimestamp}`. Moderno
 *        usa tabla PG `asig_ttl_log` con UNIQUE (asig_id, expired_at) =>
 *        idempotencia dura.
 *
 * Decisiones de contrato (R24 P11.H):
 *   - Funciones puras: no I/O, deterministicas por (linea, now).
 *   - Zona horaria UTC: toda fecha se compara en epoch ms (via `.getTime()`).
 *   - `state` moderno reemplaza al `state === 'ASIG'` legacy:
 *       'activo'   = reserva activa (candidato a ambos TTLs).
 *       'expired'  = TTL 60d aplicado (ya no reserva ni figura como demanda).
 *       'released' = reparto entrego o admin cancelo.
 *   - `shouldExpire` es true SOLO para state='activo' y edad > 60d (strict >).
 *     60d exacto NO expira (margen seguro, tests dia 60 OK, dia 61 expira).
 *   - `lineReservesStockFisico` es true solo para state='activo' y edad <= 7d
 *     (<= inclusivo, dia 7 reserva, dia 8 no).
 *
 * Invariante conservacion (preservada legacy):
 *   qtyOpen + qtyAsignada + qtyInvoiced + qtyCancelled + qtyExpired == qtyTotal
 *   El moderno mantiene esta identidad via snapshots proyectados aparte
 *   (`getStockBreakdown` + buckets). Al expirar en PG se hace:
 *     UPDATE stock_asignado
 *       SET state='expired', expired_at=NOW(), qty_asignada=0
 *       WHERE id=$1 AND state='activo';
 *   El `qty_asignada` que sale pasa al bucket qtyExpired via proyeccion,
 *   NO en esta tabla (equivale a la nota legacy "snapshot aparte").
 */

export const RESERVA_TTL_DAYS = 7;
export const TTL_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface AsigLineaTtl {
  /** Alias legacy `asig_at`. En PG = columna `assigned_at`. */
  readonly asig_at: Date;
  readonly state: 'activo' | 'expired' | 'released';
}

/**
 * ¿La linea ASIG reserva stock fisico en el calculo `getStockLibre`?
 *
 * Reglas:
 *   - state != 'activo' NUNCA reserva.
 *   - Edad desde asig_at > 7d NUNCA reserva (soft TTL).
 *   - Edad <= 7d (inclusivo) reserva si state='activo'.
 *
 * NOTA: aun cuando `shouldExpire` retorne true (edad > 60d), si la linea
 * sigue con state='activo' porque el worker todavia no corrio, esta fn
 * tambien retorna false (coherente: no bloquea stock). El expire fisico
 * lo hace el worker.
 */
export function lineReservesStockFisico(linea: AsigLineaTtl, now: Date): boolean {
  if (linea.state !== 'activo') return false;
  const asigMs = linea.asig_at.getTime();
  if (!Number.isFinite(asigMs)) return false;
  const nowMs = now.getTime();
  const daysSince = (nowMs - asigMs) / DAY_MS;
  return daysSince <= RESERVA_TTL_DAYS;
}

/**
 * ¿La linea debe expirarse (TTL 60d)?
 *
 * Reglas:
 *   - state != 'activo' NUNCA expira (idempotencia).
 *   - Edad desde asig_at > 60d expira.
 *   - Edad == 60d NO expira (margen seguro frente a drift de reloj).
 */
export function shouldExpire(linea: AsigLineaTtl, now: Date): boolean {
  if (linea.state !== 'activo') return false;
  const asigMs = linea.asig_at.getTime();
  if (!Number.isFinite(asigMs)) return false;
  const nowMs = now.getTime();
  const daysSince = (nowMs - asigMs) / DAY_MS;
  return daysSince > TTL_DAYS;
}

/**
 * Edad en dias desde asig_at. Util para diagnostico / UI.
 * No usar para decisiones de reserva/expire: usar las fns dedicadas.
 */
export function ageDays(linea: AsigLineaTtl, now: Date): number {
  const asigMs = linea.asig_at.getTime();
  const nowMs = now.getTime();
  if (!Number.isFinite(asigMs) || !Number.isFinite(nowMs)) return 0;
  return Math.max(0, (nowMs - asigMs) / DAY_MS);
}
