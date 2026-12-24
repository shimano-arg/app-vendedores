import type { PedidosTxRepository } from '../repositories/pedidos-tx.repository.js';

/**
 * R18 Frente C §10.1 — Auto-confirm worker.
 *
 * Preserva contrato legacy `functions/auto-confirm-pedidos.js`:
 *   - Frecuencia 2 min (externa, ver cron-config.yaml).
 *   - Umbral 10 min.
 *   - Kill switch (externo, flag app_config/auto_confirm.enabled;
 *     caller debe chequear antes).
 *
 * Idempotencia:
 *   - `autoConfirmPending` llama a `confirm` por pedido, que es
 *     idempotente (ya-confirmed -> no-op).
 *   - El `syncBatchId` pasado identifica el run; util para audit.
 *
 * Concurrencia:
 *   - Con 2 workers en paralelo, ambos listan pending y pueden claimar
 *     el mismo id. Confirm hace SELECT FOR UPDATE del pedido, asi que
 *     el segundo ve state='confirmed' y retorna idempotente.
 */

export interface AutoConfirmTickOptions {
  readonly olderMinutes?: number;
  readonly limit?: number;
  readonly syncBatchId?: string;
  /**
   * Kill switch. Si es `false`, no procesa nada. Caller resuelve el
   * flag en otro lado (p.ej. app_config desde admin UI).
   */
  readonly enabled?: boolean;
}

export interface AutoConfirmTickResult {
  readonly skipped: 'disabled' | null;
  readonly processed: number;
  readonly confirmed: number;
  readonly errors: Array<{ id: string; code: string }>;
}

export function createAutoConfirmWorker(pedidosTxRepo: PedidosTxRepository) {
  async function tick(opts: AutoConfirmTickOptions = {}): Promise<AutoConfirmTickResult> {
    if (opts.enabled === false) {
      return { skipped: 'disabled', processed: 0, confirmed: 0, errors: [] };
    }
    const r = await pedidosTxRepo.autoConfirmPending({
      olderMinutes: opts.olderMinutes ?? 10,
      limit: opts.limit ?? 100,
      syncBatchId: opts.syncBatchId,
    });
    return {
      skipped: null,
      processed: r.processed,
      confirmed: r.confirmed,
      errors: r.errors,
    };
  }

  return { tick };
}

export type AutoConfirmWorker = ReturnType<typeof createAutoConfirmWorker>;
