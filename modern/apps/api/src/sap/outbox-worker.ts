import type { SapOutboxRepository, SapOutboxRecord } from '../repositories/sap-outbox.repository.js';
import type { SapAdapter } from './adapter.js';

/**
 * R18 Frente C §9 — Worker SAP outbox (polling).
 *
 * Diseño:
 *   - Polling cada `pollMs` (default 5s en runtime; tests usan ticks).
 *   - Por tick: `claimPending(batchSize)` toma hasta N pendientes y los
 *     marca `sent` (contador attempts++).
 *   - Para cada uno llama al adapter MOCK:
 *       OK + docNum          -> markAcknowledged
 *       ambiguous            -> markAmbiguous (reintentable con backoff)
 *       error no ambiguo     -> markFailed (si attempts >= maxAttempts)
 *                               si attempts < maxAttempts -> markAmbiguous
 *                               (reintenta).
 *   - El adapter MOCK NO hace HTTP. En prod este archivo seguira exactamente
 *     igual: solo cambia la fabrica del adapter.
 *
 * Idempotencia:
 *   - El adapter usa `idempotencyKey` como clave semantica. Si una ambiguous
 *     cobro, el siguiente intento recibira `duplicate: true` + mismo docNum.
 */

export interface WorkerOptions {
  readonly batchSize?: number;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
}

export interface WorkerTickResult {
  readonly claimed: number;
  readonly acknowledged: number;
  readonly ambiguous: number;
  readonly failed: number;
  readonly errors: Array<{ id: string; message: string }>;
}

export function createSapOutboxWorker(
  outboxRepo: SapOutboxRepository,
  adapter: SapAdapter,
  opts: WorkerOptions = {},
) {
  const batchSize = opts.batchSize ?? 10;
  const maxAttempts = opts.maxAttempts ?? 5;
  const retryDelayMs = opts.retryDelayMs ?? 30_000;

  async function processOne(rec: SapOutboxRecord): Promise<
    | { ok: 'acknowledged' }
    | { ok: 'ambiguous' }
    | { ok: 'failed'; reason: string }
  > {
    const resp = await adapter.sendToSAP({
      aggregateType: rec.aggregateType,
      aggregateId: rec.aggregateId,
      eventType: rec.eventType,
      idempotencyKey: rec.idempotencyKey,
      payload: rec.payload,
    });
    if (resp.ok) {
      await outboxRepo.markAcknowledged(
        rec.id,
        resp.docNum,
        'response' in resp ? resp.response : null,
      );
      return { ok: 'acknowledged' };
    }
    if (resp.ambiguous) {
      // Mantener ambiguo si quedan attempts; si no, failed.
      if (rec.attempts >= maxAttempts) {
        await outboxRepo.markFailed(
          rec.id,
          resp.error ?? 'ambiguous_max_attempts_exceeded',
        );
        return { ok: 'failed', reason: resp.error ?? 'ambiguous_max' };
      }
      await outboxRepo.markAmbiguous(
        rec.id,
        resp.error ?? 'sap_ambiguous',
        retryDelayMs,
      );
      return { ok: 'ambiguous' };
    }
    // Error claro.
    await outboxRepo.markFailed(rec.id, resp.error ?? 'sap_error');
    return { ok: 'failed', reason: resp.error ?? 'sap_error' };
  }

  async function tick(): Promise<WorkerTickResult> {
    const claimed = await outboxRepo.claimPending(batchSize);
    let acknowledged = 0;
    let ambiguous = 0;
    let failed = 0;
    const errors: Array<{ id: string; message: string }> = [];
    for (const rec of claimed) {
      try {
        const res = await processOne(rec);
        if (res.ok === 'acknowledged') acknowledged += 1;
        else if (res.ok === 'ambiguous') ambiguous += 1;
        else failed += 1;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'unknown_error';
        errors.push({ id: rec.id, message });
        // En caso de error inesperado del worker, degradamos a ambiguous
        // para permitir retry.
        await outboxRepo
          .markAmbiguous(rec.id, `worker_error:${message.slice(0, 180)}`, retryDelayMs)
          .catch(() => {});
      }
    }
    return {
      claimed: claimed.length,
      acknowledged,
      ambiguous,
      failed,
      errors,
    };
  }

  /**
   * Reconciliacion: toma entradas `sent` o `ambiguous` muy antiguas
   * (olderThanMs) e intenta un re-sweep forzado con el idempotency key.
   * Si el adapter responde duplicate -> acknowledged.
   */
  async function reconcile(olderThanMs = 10 * 60_000): Promise<WorkerTickResult> {
    const stuck = await outboxRepo.listStuck(olderThanMs, batchSize);
    let acknowledged = 0;
    let ambiguous = 0;
    let failed = 0;
    const errors: Array<{ id: string; message: string }> = [];
    for (const rec of stuck) {
      try {
        const resp = await adapter.sendToSAP({
          aggregateType: rec.aggregateType,
          aggregateId: rec.aggregateId,
          eventType: rec.eventType,
          idempotencyKey: rec.idempotencyKey,
          payload: rec.payload,
        });
        if (resp.ok) {
          await outboxRepo.markAcknowledged(
            rec.id,
            resp.docNum,
            'response' in resp ? resp.response : null,
          );
          acknowledged += 1;
        } else if (resp.ambiguous) {
          ambiguous += 1;
          // No cambiar estado si ya es ambiguous — solo bump next_retry.
          await outboxRepo.markAmbiguous(rec.id, resp.error ?? 'reconcile_ambiguous', retryDelayMs);
        } else {
          failed += 1;
          await outboxRepo.markFailed(rec.id, resp.error ?? 'reconcile_error');
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'unknown_error';
        errors.push({ id: rec.id, message });
      }
    }
    return {
      claimed: stuck.length,
      acknowledged,
      ambiguous,
      failed,
      errors,
    };
  }

  return {
    tick,
    reconcile,
    // Metadata for tests
    get options() {
      return { batchSize, maxAttempts, retryDelayMs };
    },
  };
}

export type SapOutboxWorker = ReturnType<typeof createSapOutboxWorker>;
