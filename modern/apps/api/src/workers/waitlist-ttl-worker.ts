import type { WaitlistRepository } from '../repositories/waitlist.repository.js';
import type { NotificationsRepository } from '../repositories/notifications.repository.js';

/**
 * R18 Frente C §10.2 — Waitlist TTL worker.
 *
 * CRITICO:
 *   - Este worker NO BORRA waitlists.
 *   - Lista de Espera NO compromete stock (feedback v974 2026-09-17).
 *   - Sin contrato comercial de descarte automatico, el default seguro es
 *     DETECCION + NOTIFICACION al vendedor, no destruir el registro.
 *
 * Accion default: para cada waitlist no-materializada con created_at
 * anterior a `olderDays`, encolar notificacion tipo `waitlist_resolved`
 * al vendedor duenio. El vendedor decide manual si re-ofertar, archivar,
 * o descartar desde la UI.
 *
 * Idempotencia:
 *   - idempotencyKey = `waitlist-ttl-aged:${waitlistId}:${bucketDay}`
 *     evita re-notificar al mismo vendedor para el mismo waitlist
 *     el mismo dia.
 */

export interface WaitlistTtlOptions {
  readonly olderDays?: number;
  readonly limit?: number;
  readonly dryRun?: boolean;
}

export interface WaitlistTtlResult {
  readonly detected: number;
  readonly notified: number;
  readonly skippedDupe: number;
  readonly errors: Array<{ id: string; message: string }>;
}

function bucketDay(iso: string): string {
  // YYYY-MM-DD en UTC.
  return iso.slice(0, 10);
}

export function createWaitlistTtlWorker(
  waitlistRepo: WaitlistRepository,
  notificationsRepo: NotificationsRepository,
) {
  async function tick(opts: WaitlistTtlOptions = {}): Promise<WaitlistTtlResult> {
    const olderDays = opts.olderDays ?? 7;
    const limit = opts.limit ?? 100;
    const today = bucketDay(new Date().toISOString());

    const stale = await waitlistRepo.listStaleWaitlists({ olderDays, limit });
    let notified = 0;
    let skippedDupe = 0;
    const errors: Array<{ id: string; message: string }> = [];

    for (const w of stale) {
      if (opts.dryRun) continue;
      try {
        const idempotencyKey = `waitlist-ttl-aged:${w.id}:${today}`;
        const result = await notificationsRepo.sendNotification({
          idempotencyKey,
          type: 'waitlist_resolved',
          channel: 'in_app',
          targetUid: w.vendedorId,
          targetEmail: null,
          fromUid: 'system:waitlist-ttl-worker',
          fromEmail: null,
          title: 'Waitlist vencida',
          body: `Waitlist ${w.id} (cliente ${w.clienteId}) pendiente hace >= ${olderDays} dias.`,
          payload: {
            waitlistId: w.id,
            clienteId: w.clienteId,
            createdAt: w.createdAt,
            olderDays,
          },
        });
        if (result.created) notified += 1;
        else skippedDupe += 1;
      } catch (err) {
        errors.push({
          id: w.id,
          message: err instanceof Error ? err.message : 'worker_error',
        });
      }
    }

    return {
      detected: stale.length,
      notified,
      skippedDupe,
      errors,
    };
  }

  return { tick };
}

export type WaitlistTtlWorker = ReturnType<typeof createWaitlistTtlWorker>;
