import type { WaitlistRepository } from '../repositories/waitlist.repository.js';
import { WAITLIST_TTL_BY_SOURCE } from '../repositories/waitlist.repository.js';

/**
 * R24 P11.D — Worker TTL de waitlists con trazabilidad.
 *
 * Diferencias vs `waitlist-ttl-worker.ts` (R18 §10.2):
 *   - R18 solo DETECTA + NOTIFICA; no cambia state.
 *   - P11.D marca `state='expired'` (sin borrar fila ni items). Vista
 *     `waitlists_active` excluye expired => endpoints operativos ya no
 *     la ven.
 *   - Si la WL tiene `source_asig_id`, libera la ASIG asociada
 *     (`released_at=now`, `released_reason='wl_expired'`) — equivalente
 *     al efecto legacy de cancelar la linea ASIG original.
 *
 * Reconciliacion legacy:
 *   - Legacy `functions/core/waitlist-ttl-core.js` TTL 7d aplica SOLO a
 *     `source='stock-asignado-batch'`. Moderno respeta esa misma regla
 *     por default via `WAITLIST_TTL_BY_SOURCE`.
 *   - Otras sources (ej. 'crear-manual') NO tienen TTL automatico:
 *     `expires_at` queda NULL al crear y el worker no las toca salvo
 *     que se pase `fallbackOlderDays` (opt-in explicito).
 *   - Legacy TTL 60d (`asig-ttl-core.js`) NO toca waitlists, expira
 *     lineas ASIG en `pedidos`. Fuera del scope de este worker.
 *
 * Reloj controlado: `opts.nowIso` se propaga al repo para que tests
 * sean deterministicos sin tocar `Date.now()` global.
 */

export interface WaitlistTtlRunOptions {
  /**
   * Fallback aplicado SOLO a waitlists que no tienen `expires_at` seteado.
   * Si se omite, estas waitlists no expiran. El default legacy equivalente
   * es 7 (mismo TTL que stock-asignado-batch).
   */
  readonly fallbackOlderDays?: number;
  readonly limit?: number;
  readonly dryRun?: boolean;
  /** Reloj controlado: ISO 8601. Default `new Date()`. */
  readonly nowIso?: string;
}

export interface WaitlistTtlRunResult {
  readonly detected: number;
  readonly expired: number;
  readonly asigReleased: number;
  readonly errors: ReadonlyArray<{ id: string; message: string }>;
}

export function createWaitlistTtlWithTracing(waitlistRepo: WaitlistRepository) {
  /**
   * Ejecuta un tick. Idempotente: si la WL ya pasó a state != 'open',
   * `expireWaitlist` devuelve `{expired:false}` sin side effects.
   */
  async function run(opts: WaitlistTtlRunOptions = {}): Promise<WaitlistTtlRunResult> {
    const nowIso = opts.nowIso ?? new Date().toISOString();
    const stale = await waitlistRepo.listStaleWaitlists({
      olderDays: opts.fallbackOlderDays,
      nowIso,
      limit: opts.limit ?? 100,
    });

    let expiredCount = 0;
    let asigReleasedCount = 0;
    const errors: Array<{ id: string; message: string }> = [];

    for (const w of stale) {
      if (opts.dryRun) continue;
      try {
        const res = await waitlistRepo.expireWaitlist(w.id, nowIso);
        if (res.expired) expiredCount += 1;
        if (res.asigReleased) asigReleasedCount += 1;
      } catch (err) {
        errors.push({
          id: w.id,
          message: err instanceof Error ? err.message : 'worker_error',
        });
      }
    }

    return {
      detected: stale.length,
      expired: expiredCount,
      asigReleased: asigReleasedCount,
      errors,
    };
  }

  return {
    run,
    /** Constantes expuestas para tests / logs. */
    _ttlBySource: WAITLIST_TTL_BY_SOURCE,
  };
}

export type WaitlistTtlWithTracingWorker = ReturnType<typeof createWaitlistTtlWithTracing>;
