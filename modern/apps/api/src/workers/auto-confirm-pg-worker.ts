import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import type { Database } from '@shimano/db';
import type { PedidosTxRepository } from '../repositories/pedidos-tx.repository.js';

/**
 * R19 Frente B §8.e — Auto-confirm worker con pg_try_advisory_lock.
 *
 * Diferencia vs R18 `auto-confirm-worker.ts`:
 *   - R18 era una tick() function sin lock. Si dos cron runners
 *     coinciden en el mismo segundo, ambos procesan la misma lista
 *     (idempotent-safe pero inefficient).
 *   - R19 toma `pg_try_advisory_lock(hash('auto-confirm'))`. Si otro
 *     worker ya tiene el lock, este tick NO-OPs con un flag claro
 *     `skipped: 'lock_held'`.
 *
 * Contrato legacy preservado:
 *   - Frecuencia 2 min (cron-config.yaml).
 *   - Umbral 10 min desde `createdAt` o `updatedAt`.
 *   - Kill switch externo (app_config.auto_confirm.enabled).
 *
 * Semantica del lock:
 *   - `pg_try_advisory_lock(k)` es session-scoped — NO transaction-scoped.
 *     Requiere `pg_advisory_unlock(k)` para liberar.
 *   - Tecnica: construimos un hash int64 estable del string "auto-confirm"
 *     y lo usamos como lock id.
 *
 * NO deploy productivo: solo codigo + test.
 */

export interface AutoConfirmPgTickOptions {
  readonly olderMinutes?: number;
  readonly limit?: number;
  readonly syncBatchId?: string;
  readonly enabled?: boolean;
  /** Si false, skip el lock (util para tests). Default true. */
  readonly useAdvisoryLock?: boolean;
}

export interface AutoConfirmPgTickResult {
  readonly skipped: 'disabled' | 'lock_held' | null;
  readonly processed: number;
  readonly confirmed: number;
  readonly errors: ReadonlyArray<{ id: string; code: string }>;
  readonly lockAcquired: boolean;
}

/**
 * Hash estable string -> int64 safe. Usamos la hashIntoRange tecnica
 * de PG con `hashtext`.
 */
const LOCK_KEY_NAME = 'modern:auto-confirm';

export function createAutoConfirmPgWorker(deps: {
  readonly pedidosTxRepo: PedidosTxRepository;
  readonly db?: Kysely<Database>;
}) {
  const { pedidosTxRepo, db } = deps;

  async function tick(opts: AutoConfirmPgTickOptions = {}): Promise<AutoConfirmPgTickResult> {
    if (opts.enabled === false) {
      return {
        skipped: 'disabled',
        processed: 0,
        confirmed: 0,
        errors: [],
        lockAcquired: false,
      };
    }

    const useLock = opts.useAdvisoryLock !== false;
    if (useLock && db) {
      // pg_try_advisory_lock con 2 ints (key1=hashtext, key2=0).
      const res = await db
        .selectNoFrom(
          sql<boolean>`pg_try_advisory_lock(hashtext(${LOCK_KEY_NAME}), 0)`.as('ok'),
        )
        .executeTakeFirst();
      if (!res?.ok) {
        return {
          skipped: 'lock_held',
          processed: 0,
          confirmed: 0,
          errors: [],
          lockAcquired: false,
        };
      }
      try {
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
          lockAcquired: true,
        };
      } finally {
        await db
          .selectNoFrom(
            sql<boolean>`pg_advisory_unlock(hashtext(${LOCK_KEY_NAME}), 0)`.as('ok'),
          )
          .executeTakeFirst()
          .catch(() => {
            // Log y seguir — el lock se liberara al cerrar la sesion.
          });
      }
    }
    // Fallback: sin lock (fixture mode o useAdvisoryLock=false).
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
      lockAcquired: false,
    };
  }

  return { tick, lockKeyName: LOCK_KEY_NAME };
}

export type AutoConfirmPgWorker = ReturnType<typeof createAutoConfirmPgWorker>;
