import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import type { Database } from '@shimano/db';
import type {
  SqCancelCandidate,
  SqCancelCandidatesRepository,
} from '../repositories/sq-cancel-candidates.repository.js';
import type { SapOutboxRepository } from '../repositories/sap-outbox.repository.js';

/**
 * R24 P11.B — Worker moderno de cancelacion automatica de cotizaciones SAP.
 *
 * Migra `sqCancelExpiredCF` (functions/core/sq-cancel-core.js + index.js
 * lineas 2695-2781). Contrato en `sq-cancel-worker.contract.md`.
 *
 * Pipeline:
 *   1. Chequear kill switch (`SQ_CANCEL_WORKER_ENABLED` o flag inyectado).
 *      Si OFF -> skipped='disabled'. No lee candidatos. No encola.
 *   2. (opcional) Tomar advisory lock via `pg_try_advisory_lock` para
 *      evitar que dos ticks concurrentes compitan por el mismo set.
 *      Reutiliza patron de `auto-confirm-pg-worker`.
 *   3. Listar candidatos via `SqCancelCandidatesRepository.listExpiredCandidates`.
 *   4. Para cada candidato, encolar un evento `pedido_cancelled` en
 *      `sap_outbox` con idempotencyKey = `sq-cancel:<pedido>:<docNum>:<bucketDay>`.
 *      - Si el outbox ya tiene fila para `(pedido, pedido_cancelled)` por
 *        UNIQUE, enqueue devuelve `created=false`. Idempotencia nativa.
 *   5. Modo shadow: si `shadowMode=true` o `SAP_ADAPTER_ENABLED !== 'true'`,
 *      NO encola. Solo acumula el candidato en `candidates[]` del log.
 *
 * NO toca `pedido_lineas.estado`: la transicion a 'cancelled' corre por
 * el `sap-outbox-worker.reconcile` cuando SAP responde `acknowledged`.
 *
 * Fail-closed:
 *   - `enabled=false` default.
 *   - `shadowMode=true` por default cuando `SAP_ADAPTER_ENABLED !== 'true'`.
 *
 * Idempotencia:
 *   - idempotencyKey incluye `bucketDay` -> si el worker reintenta el mismo
 *     dia, dedupe por idempotency_key del schema 032.
 *   - Si al dia siguiente el pedido sigue siendo candidato (reconcile
 *     fallo), el idempotencyKey cambia pero enqueue skipea igual por
 *     UNIQUE(aggregate_type, aggregate_id, event_type). Semantica correcta:
 *     NO re-encolamos un pedido que ya tiene una cancelacion en vuelo.
 */

const LOCK_KEY_NAME = 'modern:sq-cancel-sweep';
const DEFAULT_TTL_DAYS = 15;
const DEFAULT_LIMIT = 200;

export interface SqCancelTickOptions {
  readonly ttlDays?: number;
  readonly limit?: number;
  /**
   * Si `false`, devuelve `skipped='disabled'` sin leer candidatos.
   * Default: `true`. El caller puede leer de `process.env` o config.
   */
  readonly enabled?: boolean;
  /**
   * Si `true`, lista candidatos + log pero NO encola en `sap_outbox`.
   * Equivale al modo 'shadow' legacy. Default: auto (ver `resolveShadow`).
   */
  readonly shadowMode?: boolean;
  /**
   * Toma advisory lock (default `true` si hay db). `false` util para tests.
   */
  readonly useAdvisoryLock?: boolean;
  /**
   * Clock inyectable para bucket day. Default `Date.now`.
   */
  readonly now?: () => Date;
}

export interface SqCancelTickResult {
  readonly skipped: 'disabled' | 'lock_held' | null;
  readonly shadow: boolean;
  readonly candidatesCount: number;
  readonly enqueued: number;
  readonly skippedDupe: number;
  readonly skippedFactura: number;
  readonly errors: ReadonlyArray<{ pedidoId: string; message: string }>;
  readonly candidates: ReadonlyArray<SqCancelCandidate>;
  readonly ttlDays: number;
}

export interface SqCancelWorkerDeps {
  readonly candidatesRepo: SqCancelCandidatesRepository;
  readonly outboxRepo: SapOutboxRepository;
  /** Opcional: Kysely para tomar advisory lock. */
  readonly db?: Kysely<Database>;
  /** Default: `process.env.SAP_ADAPTER_ENABLED === 'true'`. */
  readonly adapterEnabled?: () => boolean;
}

function resolveAdapterEnabled(deps: SqCancelWorkerDeps): boolean {
  if (typeof deps.adapterEnabled === 'function') {
    return deps.adapterEnabled();
  }
  return process.env.SAP_ADAPTER_ENABLED === 'true';
}

function bucketDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function createSqCancelWorker(deps: SqCancelWorkerDeps) {
  const { candidatesRepo, outboxRepo, db } = deps;

  async function tick(opts: SqCancelTickOptions = {}): Promise<SqCancelTickResult> {
    const ttlDays = opts.ttlDays ?? DEFAULT_TTL_DAYS;
    const limit = opts.limit ?? DEFAULT_LIMIT;
    const useLock = opts.useAdvisoryLock !== false && Boolean(db);
    const nowFn = opts.now ?? (() => new Date());

    if (opts.enabled === false) {
      return {
        skipped: 'disabled',
        shadow: false,
        candidatesCount: 0,
        enqueued: 0,
        skippedDupe: 0,
        skippedFactura: 0,
        errors: [],
        candidates: [],
        ttlDays,
      };
    }

    // Resolver modo shadow: explicito > env.
    const shadowFromEnv = !resolveAdapterEnabled(deps);
    const shadow = opts.shadowMode ?? shadowFromEnv;

    // Advisory lock (solo con db real).
    if (useLock && db) {
      const res = await db
        .selectNoFrom(
          sql<boolean>`pg_try_advisory_lock(hashtext(${LOCK_KEY_NAME}), 0)`.as('ok'),
        )
        .executeTakeFirst();
      if (!res?.ok) {
        return {
          skipped: 'lock_held',
          shadow,
          candidatesCount: 0,
          enqueued: 0,
          skippedDupe: 0,
          skippedFactura: 0,
          errors: [],
          candidates: [],
          ttlDays,
        };
      }
      try {
        return await runCore({ ttlDays, limit, shadow, nowFn });
      } finally {
        await db
          .selectNoFrom(
            sql<boolean>`pg_advisory_unlock(hashtext(${LOCK_KEY_NAME}), 0)`.as('ok'),
          )
          .executeTakeFirst()
          .catch(() => {
            /* best-effort; sesion-close libera igual. */
          });
      }
    }

    return runCore({ ttlDays, limit, shadow, nowFn });
  }

  async function runCore(args: {
    ttlDays: number;
    limit: number;
    shadow: boolean;
    nowFn: () => Date;
  }): Promise<SqCancelTickResult> {
    const { ttlDays, limit, shadow, nowFn } = args;
    const candidates = await candidatesRepo.listExpiredCandidates({
      ttlDays,
      limit,
    });

    let enqueued = 0;
    let skippedDupe = 0;
    let skippedFactura = 0;
    const errors: Array<{ pedidoId: string; message: string }> = [];
    const day = bucketDay(nowFn());

    for (const c of candidates) {
      // Defense-in-depth: si hay factura, NO encolar. El SAP side
      // confirmaria no-cancellable igual (TargetType=Delivery/Order).
      if (c.hasFactura) {
        skippedFactura += 1;
        continue;
      }
      if (shadow) {
        // No encolamos. El log acumula el candidato.
        continue;
      }
      try {
        const idempotencyKey = `sq-cancel:${c.pedidoId}:${c.docNum}:${day}`;
        const r = await outboxRepo.enqueue({
          aggregateType: 'pedido',
          aggregateId: c.pedidoId,
          eventType: 'pedido_cancelled',
          payload: {
            pedidoId: c.pedidoId,
            docNum: c.docNum,
            reason: 'sq_ttl_expired',
            ttlDays,
            ageDays: c.ageDays,
            cancelledByWorker: 'sq-cancel-worker',
            confirmedAt: c.confirmedAt,
            openLinesCount: c.openLines.length,
            totalUnits: c.totalUnits,
            totalArs: c.totalArs,
            bucketDay: day,
          },
          idempotencyKey,
        });
        if (r.created) {
          enqueued += 1;
        } else {
          skippedDupe += 1;
        }
      } catch (err) {
        errors.push({
          pedidoId: c.pedidoId,
          message: err instanceof Error ? err.message : 'enqueue_error',
        });
      }
    }

    return {
      skipped: null,
      shadow,
      candidatesCount: candidates.length,
      enqueued,
      skippedDupe,
      skippedFactura,
      errors,
      candidates,
      ttlDays,
    };
  }

  return { tick, lockKeyName: LOCK_KEY_NAME };
}

export type SqCancelWorker = ReturnType<typeof createSqCancelWorker>;
