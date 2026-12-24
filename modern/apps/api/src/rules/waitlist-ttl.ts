/**
 * R19 Frente B §8.a — Waitlist TTL matching contrato legacy.
 *
 * Contrato legacy exacto (ver `functions/core/waitlist-ttl-core.js` v1280/v1281):
 *   - TTL = 7 dias desde `created_at`.
 *   - Scope: SOLO waitlists con `source === 'stock-asignado-batch'`.
 *   - Accion al expirar (legacy):
 *       1. Si `pedidosOrigenes[]` presente: cancelar las lineas ASIG
 *          originales (split parcial si qtyAsignada < qtyOpen, cancel
 *          entera si qtyAsignada === qtyOpen).
 *       2. Delete del doc waitlist.
 *       3. Audit log.
 *   - Lo que NO hace (feedback v974 2026-09-17):
 *       - NO compromete stock.
 *       - NO toca waitlists de otros flows (crear-manual, excel-revision).
 *       - NO toca ASIG rows que NO estan en `pedidosOrigenes` del waitlist.
 *
 * Esta regla implementa la DETECCION pura (expiresAt < now && scope valido).
 * El worker `waitlist-ttl-worker.ts` orquesta la accion (hoy: notificacion).
 * Legacy destruye; moderno solo notifica + marca candidate-to-expire.
 *
 * Decision R19:
 *   - NO replicamos la cancelacion automatica de ASIG lines porque es una
 *     accion destructiva y el modern api aun no corre en prod. Preservamos
 *     la deteccion exacta (7d + scope) para que cuando se cablee la accion,
 *     lo haga con el mismo contrato que legacy.
 */

export const WAITLIST_TTL_DAYS = 7;
export const WAITLIST_TTL_SCOPE_SOURCE = 'stock-asignado-batch' as const;

export interface WaitlistCandidate {
  readonly id: string;
  readonly vendedorId: string;
  readonly clienteId: string;
  readonly source: string | null;
  readonly createdAt: string; // ISO
  readonly expiresAt?: string | null; // Si esta pre-calculado, lo usamos.
  readonly materializedAt?: string | null;
}

export interface WaitlistExpired extends WaitlistCandidate {
  readonly expiredAt: string; // Momento efectivo donde cruzo el umbral.
  readonly ageDays: number; // Edad real al detectar.
}

/**
 * Detecta si un waitlist candidato esta expirado segun contrato legacy.
 * Pure function: no side effects, no I/O.
 */
export function isWaitlistExpired(
  w: WaitlistCandidate,
  nowIso: string = new Date().toISOString(),
): boolean {
  // Scope: solo stock-asignado-batch (legacy v1280).
  if (w.source !== WAITLIST_TTL_SCOPE_SOURCE) return false;
  // Materialized waitlists no expiran (ya se convirtieron en pedido).
  if (w.materializedAt) return false;

  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) return false;

  // Preferir expiresAt si existe (legacy lo pre-calcula al crear).
  if (w.expiresAt) {
    const expMs = Date.parse(w.expiresAt);
    if (Number.isFinite(expMs)) return expMs <= nowMs;
  }
  // Fallback a createdAt + 7d.
  const createdMs = Date.parse(w.createdAt);
  if (!Number.isFinite(createdMs)) return false;
  const expiryMs = createdMs + WAITLIST_TTL_DAYS * 24 * 60 * 60 * 1000;
  return expiryMs <= nowMs;
}

export function computeAgeDays(w: WaitlistCandidate, nowIso: string = new Date().toISOString()): number {
  const createdMs = Date.parse(w.createdAt);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(createdMs) || !Number.isFinite(nowMs)) return 0;
  return Math.max(0, (nowMs - createdMs) / (24 * 60 * 60 * 1000));
}

/**
 * Filtra una lista de candidates y devuelve los expirados con metadata.
 * Pure.
 */
export function detectExpired(
  waitlists: ReadonlyArray<WaitlistCandidate>,
  nowIso: string = new Date().toISOString(),
): ReadonlyArray<WaitlistExpired> {
  const out: WaitlistExpired[] = [];
  for (const w of waitlists) {
    if (!isWaitlistExpired(w, nowIso)) continue;
    out.push({
      ...w,
      expiredAt: nowIso,
      ageDays: computeAgeDays(w, nowIso),
    });
  }
  return out;
}
