import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import type { Database, SapOutboxState } from '@shimano/db';
import type { SapAdapter } from '../sap/adapter.js';
import type {
  SapOutboxRecord,
  SapOutboxRepository,
} from '../repositories/sap-outbox.repository.js';

/**
 * R19 Frente B — Worker SAP outbox REAL (PG-native claim).
 *
 * Diferencia vs R18 `src/sap/outbox-worker.ts`:
 *   - El R18 era una abstraccion sobre el repo (claim via Repo API)
 *     aceptable para fixtures pero no probada con PG real + 2 workers
 *     concurrentes compitiendo por el mismo lote.
 *   - Este worker emite SQL directo a Postgres (via Kysely) para
 *     `UPDATE ... SET state='claimed' ... WHERE id IN (
 *        SELECT id FROM sap_outbox WHERE ... FOR UPDATE SKIP LOCKED
 *     ) RETURNING *`.
 *     SKIP LOCKED garantiza que dos workers paralelos toman lotes
 *     disjuntos sin deadlock.
 *   - Soporta cold-restart recovery: filas quedadas en estado `sent`
 *     con `updated_at` > `inflightTtlMs` atras se tratan como huerfanas
 *     y se re-claiman.
 *   - Reconciliation hook `onSapResponse(sapDocNum)` matching por
 *     idempotency_key para cuando SAP responda via callback tardio.
 *
 * Estados semanticos (map al schema 032 actual):
 *   - pending       -> `pending`
 *   - claimed       -> `sent`    (claim atomico, el worker lo tomo)
 *   - in_progress   -> `sent`    (mientras se llama al adapter)
 *   - done          -> `acknowledged`
 *   - failed        -> `failed`
 *   - ambiguous     -> `ambiguous`
 *
 * El brief R19 pide los nombres `claimed/in_progress/done`. Mapeamos a
 * los estados existentes del schema 032 (sent/acknowledged) para NO
 * romper compatibilidad con el escritor existente (R18 §9). El naming
 * "claimed" vive a nivel de API: `tick()` devuelve `claimed` como alias
 * de "filas que entraron a in-flight en este tick".
 *
 * Idempotencia:
 *   - PG: UNIQUE(idempotency_key) + UNIQUE(aggregate_type, aggregate_id,
 *     event_type). Enqueue con ON CONFLICT DO NOTHING garantiza que una
 *     segunda escritura con la misma key NO crea una segunda fila
 *     (se deduplica en PG, no en memoria).
 *   - El adapter mock cachea por idempotency_key — sap reales con
 *     U_IDempotencyKey tendrian el mismo comportamiento.
 *
 * Multi-worker safety:
 *   - FOR UPDATE SKIP LOCKED en el SELECT que alimenta el UPDATE
 *     significa que si el worker A ya tiene lock sobre el row X,
 *     el worker B "salta" X y toma el siguiente. Zero deadlocks.
 *   - El UPDATE ... RETURNING retorna las filas que ESE worker claimed.
 *
 * NO deploy productivo: solo codigo + tests. Caller (p.ej. cron o
 * trigger PG NOTIFY) decide cuando invocar `tick()`.
 */

export interface SapOutboxWorkerOptions {
  readonly batchSize?: number;
  /** maxAttempts: tras este nivel de attempts, ambiguous -> failed. */
  readonly maxAttempts?: number;
  /** retryDelayMs: backoff base para ambiguous. Exponencial por attempt. */
  readonly retryDelayMs?: number;
  /** inflightTtlMs: si un row sigue `sent` mas que esto, es huerfano. */
  readonly inflightTtlMs?: number;
  /** workerId: identificador textual para debug/logging. */
  readonly workerId?: string;
  /**
   * R24 P1.B — TTL del claim_token. Tras `claimTokenTtlMs` desde
   * el claim, `cleanupExpiredClaims()` libera el row. Default 30s.
   * Debe ser < inflightTtlMs para que el token expire ANTES que
   * el inflight recovery lo tome como huerfano.
   */
  readonly claimTokenTtlMs?: number;
}

export interface SapOutboxTickResult {
  /** Filas que este tick tomo (incluye recovery de inflights huerfanos). */
  readonly claimed: number;
  readonly acknowledged: number;
  readonly ambiguous: number;
  readonly failed: number;
  readonly recovered: number;
  /**
   * R24 P1.B — filas donde el ack/mark fue rechazado porque el
   * `claim_token` ya no era de este worker (lo libero el cleanup
   * o lo tomo otro worker). NO contamos en ack/ambiguous/failed
   * porque no mutamos el row localmente.
   */
  readonly ownershipMismatch: number;
  readonly errors: ReadonlyArray<{ id: string; message: string }>;
  readonly workerId: string;
}

export interface ReconcileResult {
  readonly matchedBySapDocNum: number;
  readonly matchedByIdempotencyKey: number;
  readonly notFound: number;
}

export interface SapOutboxWorkerDeps {
  readonly outboxRepo: SapOutboxRepository;
  readonly adapter: SapAdapter;
  /**
   * Kysely db cuando se quiere PG-native claim (recomendado prod).
   * Cuando NO esta: se cae al claim del repo (fixture-mode, compat R18).
   */
  readonly db?: Kysely<Database>;
}

/**
 * Backoff exponencial determinista: base * 2^attempts.
 * attempts=1 -> base, attempts=2 -> base*2, attempts=3 -> base*4...
 * Capped a 30 min (prod-sane).
 */
function computeBackoffMs(attempts: number, baseMs: number): number {
  const exp = Math.min(attempts - 1, 10); // cap a 2^10 para no overflow.
  const ms = baseMs * Math.pow(2, Math.max(0, exp));
  return Math.min(ms, 30 * 60_000);
}

function nextId(prefix = 'worker'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createSapOutboxWorker(deps: SapOutboxWorkerDeps, opts: SapOutboxWorkerOptions = {}) {
  const { outboxRepo, adapter, db } = deps;
  const batchSize = opts.batchSize ?? 10;
  const maxAttempts = opts.maxAttempts ?? 3;
  const retryDelayMs = opts.retryDelayMs ?? 30_000;
  const inflightTtlMs = opts.inflightTtlMs ?? 5 * 60_000;
  const workerId = opts.workerId ?? nextId('worker');
  const claimTokenTtlMs = opts.claimTokenTtlMs ?? 30_000;

  /**
   * PG-native claim: atomico, multi-worker safe via SKIP LOCKED.
   * Tambien recupera inflights huerfanos (`sent` con updated_at > ttl).
   *
   * R24 P1.B — Genera un `claim_token` UUID por batch y lo graba en
   * la fila junto con `claim_expires_at` (NOW() + claimTokenTtlMs) y
   * `claim_worker_id`. Solo considera filas con `claim_token IS NULL`
   * (libres) para no pisar un claim ajeno. La recuperacion de
   * inflights huerfanos sigue basada en `updated_at < inflightCutoff`
   * — defensa en profundidad para rows legacy o claims zombie que
   * pasaron el cleanup scheduled.
   */
  async function claimBatchPg(): Promise<readonly SapOutboxRecord[]> {
    const batchToken = randomUUID();
    if (!db) {
      // Fallback a repo (fixture-mode).
      return outboxRepo.claimPending(batchSize, {
        token: batchToken,
        ttlMs: claimTokenTtlMs,
        workerId,
      });
    }
    const inflightCutoffIso = new Date(Date.now() - inflightTtlMs).toISOString();
    const claimExpiresIso = new Date(Date.now() + claimTokenTtlMs).toISOString();
    return db.transaction().execute(async (trx) => {
      // Un solo UPDATE que abarca:
      //   - pending (siempre)
      //   - ambiguous con next_retry_at <= now
      //   - sent huerfano (updated_at < inflightCutoff)
      // FOR UPDATE SKIP LOCKED en el inner SELECT garantiza que
      // 2 workers no se pelean el mismo row.
      //
      // R24 P1.B — adicional: filtramos `claim_token IS NULL` para
      // que un row ya tokenizado por otro worker (claim fresco y no
      // expirado) no sea tomado aca. El sweep de inflights huerfanos
      // con updated_at viejo sigue tomandolos aunque tengan token
      // (el claim murio, el cleanup todavia no corrio).
      const candidates = await trx
        .selectFrom('sap_outbox')
        .select(['id'])
        .where((eb) =>
          eb.or([
            eb.and([
              eb('state', '=', 'pending' as SapOutboxState),
              eb('claim_token', 'is', null),
            ]),
            eb.and([
              eb('state', '=', 'ambiguous' as SapOutboxState),
              eb('next_retry_at', '<=', sql<Date>`NOW()`),
              eb('claim_token', 'is', null),
            ]),
            eb.and([
              eb('state', '=', 'sent' as SapOutboxState),
              eb('updated_at', '<', sql<Date>`${inflightCutoffIso}::timestamptz`),
            ]),
          ]),
        )
        .orderBy('created_at', 'asc')
        .limit(batchSize)
        .forUpdate()
        .skipLocked()
        .execute();

      if (candidates.length === 0) return [];
      const ids = candidates.map((c) => c.id);
      const rows = await trx
        .updateTable('sap_outbox')
        .set({
          state: 'sent' as SapOutboxState,
          attempts: sql<number>`attempts + 1`,
          claim_token: batchToken,
          claim_expires_at: claimExpiresIso,
          claim_worker_id: workerId,
        })
        .where('id', 'in', ids)
        .returningAll()
        .execute();

      return rows.map(rowToRecord);
    });
  }

  async function processOne(rec: SapOutboxRecord): Promise<
    | { readonly status: 'acknowledged'; readonly docNum: number }
    | { readonly status: 'ambiguous'; readonly reason: string; readonly retryInMs: number }
    | { readonly status: 'failed'; readonly reason: string }
    | { readonly status: 'ownership_mismatch'; readonly reason: string }
  > {
    // R24 P1.B — token que tenia el row cuando lo reclamamos. Lo pasamos
    // en todos los marks para que el UPDATE solo aplique si el token
    // sigue siendo nuestro. Si otro worker/cleanup lo libero, el mark
    // retorna null y abortamos sin dejar efecto local.
    const expectedToken = rec.claimToken ?? undefined;
    try {
      const resp = await adapter.sendToSAP({
        aggregateType: rec.aggregateType,
        aggregateId: rec.aggregateId,
        eventType: rec.eventType,
        idempotencyKey: rec.idempotencyKey,
        payload: rec.payload,
      });

      if (resp.ok) {
        const ack = await outboxRepo.markAcknowledged(
          rec.id,
          resp.docNum,
          'response' in resp ? resp.response : null,
          expectedToken,
        );
        if (!ack) {
          // R24 P1.B — otro worker ya reclamo este row (nuestro token
          // expiro y cleanup lo libero, o worker-B lo retomo). SAP ya
          // recibio el envio via adapter, pero idempotency_key lo
          // deduplica en el lado SAP real. Aca no escribimos nada
          // extra: el row quedo en manos del nuevo owner.
          return {
            status: 'ownership_mismatch',
            reason: 'ack_rejected_claim_token_mismatch',
          };
        }
        return { status: 'acknowledged', docNum: resp.docNum };
      }

      if (resp.ambiguous) {
        // attempts ya incrementado en claim -> rec.attempts es el intento
        // actual. maxAttempts=3 significa: reintentar 2 veces (attempts=1,
        // attempts=2), al tercer try (attempts=3) si vuelve ambiguous,
        // promover a failed.
        if (rec.attempts >= maxAttempts) {
          const failed = await outboxRepo.markFailed(
            rec.id,
            `ambiguous_max_attempts:${maxAttempts}:${resp.error ?? ''}`.slice(0, 2000),
            expectedToken,
          );
          if (!failed) {
            return {
              status: 'ownership_mismatch',
              reason: 'failed_rejected_claim_token_mismatch',
            };
          }
          return { status: 'failed', reason: 'ambiguous_max_attempts_exceeded' };
        }
        const backoff = computeBackoffMs(rec.attempts, retryDelayMs);
        const amb = await outboxRepo.markAmbiguous(
          rec.id,
          resp.error ?? 'sap_ambiguous',
          backoff,
          expectedToken,
        );
        if (!amb) {
          return {
            status: 'ownership_mismatch',
            reason: 'ambiguous_rejected_claim_token_mismatch',
          };
        }
        return { status: 'ambiguous', reason: resp.error ?? 'sap_ambiguous', retryInMs: backoff };
      }

      // Error claro no-retriable (validacion, 4xx semantico).
      const failed = await outboxRepo.markFailed(
        rec.id,
        (resp.error ?? 'sap_error').slice(0, 2000),
        expectedToken,
      );
      if (!failed) {
        return {
          status: 'ownership_mismatch',
          reason: 'failed_rejected_claim_token_mismatch',
        };
      }
      return { status: 'failed', reason: resp.error ?? 'sap_error' };
    } catch (err) {
      // Error inesperado del adapter (red, timeout, etc) -> ambiguous
      // porque no sabemos si SAP guardo o no.
      const msg = err instanceof Error ? err.message : 'unknown_adapter_error';
      if (rec.attempts >= maxAttempts) {
        const failed = await outboxRepo.markFailed(
          rec.id,
          `adapter_error_max:${msg}`.slice(0, 2000),
          expectedToken,
        );
        if (!failed) {
          return {
            status: 'ownership_mismatch',
            reason: 'failed_rejected_claim_token_mismatch',
          };
        }
        return { status: 'failed', reason: 'adapter_error_max' };
      }
      const backoff = computeBackoffMs(rec.attempts, retryDelayMs);
      const amb = await outboxRepo.markAmbiguous(
        rec.id,
        `adapter_error:${msg}`.slice(0, 2000),
        backoff,
        expectedToken,
      );
      if (!amb) {
        return {
          status: 'ownership_mismatch',
          reason: 'ambiguous_rejected_claim_token_mismatch',
        };
      }
      return { status: 'ambiguous', reason: msg, retryInMs: backoff };
    }
  }

  async function tick(): Promise<SapOutboxTickResult> {
    const claimed = await claimBatchPg();
    // Discriminar recuperados (attempts>1 cuando entraron) vs nuevos.
    // claim incrementa attempts+1 siempre, asi que rec.attempts=1 = primer tick,
    // rec.attempts>1 = recovery de ambiguous O inflight huerfano.
    let recovered = 0;
    let acknowledged = 0;
    let ambiguous = 0;
    let failed = 0;
    let ownershipMismatch = 0;
    const errors: Array<{ id: string; message: string }> = [];

    for (const rec of claimed) {
      if (rec.attempts > 1) recovered += 1;
      const r = await processOne(rec);
      if (r.status === 'acknowledged') acknowledged += 1;
      else if (r.status === 'ambiguous') ambiguous += 1;
      else if (r.status === 'failed') failed += 1;
      else ownershipMismatch += 1;
      if (r.status !== 'acknowledged') {
        errors.push({ id: rec.id, message: r.reason });
      }
    }

    return {
      claimed: claimed.length,
      acknowledged,
      ambiguous,
      failed,
      recovered,
      ownershipMismatch,
      errors,
      workerId,
    };
  }

  /**
   * Reconciliation: hook para cuando SAP responda tardiamente (callback
   * fuera-de-banda). `onSapResponse(sapDocNum, idempotencyKey?)`
   * busca la fila por idempotency_key (o por sap_doc_num si ya grabada)
   * y la mueve a acknowledged.
   */
  async function onSapResponse(params: {
    readonly sapDocNum: number;
    readonly idempotencyKey?: string;
  }): Promise<ReconcileResult> {
    const { sapDocNum, idempotencyKey } = params;
    let matchedBySapDocNum = 0;
    let matchedByIdempotencyKey = 0;
    let notFound = 0;

    if (!db) {
      // Fixture path: barrer todos los records y matchear.
      // (El repo no expone findByIdempotencyKey por ahora; usamos
      // listByState sobre `sent`+`ambiguous`.)
      const sent = await outboxRepo.listByState('sent', 1000);
      const amb = await outboxRepo.listByState('ambiguous', 1000);
      const all = [...sent, ...amb];
      for (const r of all) {
        if (idempotencyKey && r.idempotencyKey === idempotencyKey) {
          await outboxRepo.markAcknowledged(r.id, sapDocNum, {
            reconciled: true,
            sapDocNum,
          });
          matchedByIdempotencyKey += 1;
          return { matchedBySapDocNum, matchedByIdempotencyKey, notFound };
        }
        if (!idempotencyKey && r.sapDocNum === sapDocNum) {
          matchedBySapDocNum += 1;
          return { matchedBySapDocNum, matchedByIdempotencyKey, notFound };
        }
      }
      notFound += 1;
      return { matchedBySapDocNum, matchedByIdempotencyKey, notFound };
    }

    // DB path.
    if (idempotencyKey) {
      const row = await db
        .selectFrom('sap_outbox')
        .selectAll()
        .where('idempotency_key', '=', idempotencyKey)
        .executeTakeFirst();
      if (row && row.state !== 'acknowledged') {
        await outboxRepo.markAcknowledged(row.id, sapDocNum, {
          reconciled: true,
          sapDocNum,
        });
        matchedByIdempotencyKey += 1;
      } else if (!row) {
        notFound += 1;
      }
    } else {
      const row = await db
        .selectFrom('sap_outbox')
        .selectAll()
        .where('sap_doc_num', '=', sapDocNum)
        .executeTakeFirst();
      if (row) {
        matchedBySapDocNum += 1;
      } else {
        notFound += 1;
      }
    }
    return { matchedBySapDocNum, matchedByIdempotencyKey, notFound };
  }

  /**
   * Reconcile batch: toma todos los inflights huerfanos y les hace
   * un re-sweep con el adapter — si el mock responde duplicate,
   * los promueve a acknowledged.
   */
  async function reconcile(olderThanMs = 10 * 60_000): Promise<SapOutboxTickResult> {
    const stuck = await outboxRepo.listStuck(olderThanMs, batchSize);
    let acknowledged = 0;
    let ambiguous = 0;
    let failed = 0;
    let ownershipMismatch = 0;
    const errors: Array<{ id: string; message: string }> = [];
    for (const rec of stuck) {
      const r = await processOne(rec);
      if (r.status === 'acknowledged') acknowledged += 1;
      else if (r.status === 'ambiguous') ambiguous += 1;
      else if (r.status === 'failed') failed += 1;
      else ownershipMismatch += 1;
    }
    return {
      claimed: stuck.length,
      acknowledged,
      ambiguous,
      failed,
      recovered: stuck.length,
      ownershipMismatch,
      errors,
      workerId,
    };
  }

  /**
   * R24 P1.B — cleanup scheduled. Libera claim_token de rows cuyo
   * claim_expires_at ya paso (worker zombie). El row vuelve a
   * state='pending' con claim_token=NULL, listo para re-claim por
   * el proximo tick. Diseñada para correr cada ~60s via cron o
   * un simple setInterval en el host del worker.
   *
   * Thread-safe: dos invocaciones concurrentes dan resultado
   * idempotente, el UPDATE filtra por claim_token IS NOT NULL.
   *
   * Retorna cantidad de rows liberados en este sweep.
   */
  async function cleanup(): Promise<number> {
    return outboxRepo.cleanupExpiredClaims();
  }

  return {
    tick,
    onSapResponse,
    reconcile,
    cleanup,
    get options() {
      return {
        batchSize,
        maxAttempts,
        retryDelayMs,
        inflightTtlMs,
        workerId,
        claimTokenTtlMs,
      };
    },
  };
}

/**
 * R24 P1.B — cleanup scheduled standalone.
 *
 * Variante top-level para callers que no construyen un worker
 * completo (p.ej. un cron job separado): solo necesita el repo.
 * Thread-safe e idempotente, retorna cantidad liberada.
 */
export async function cleanupExpiredClaims(
  outboxRepo: SapOutboxRepository,
): Promise<number> {
  return outboxRepo.cleanupExpiredClaims();
}

/**
 * R24 P1.B — scheduler cleanup para hosts long-running.
 *
 * Arma un setInterval autoajustable que llama a
 * `cleanupExpiredClaims(repo)` cada `intervalMs` (default 60s).
 * Loguea rebotes via `onSweep` opcional. Retorna un `stop()` que
 * cancela el interval y espera a que termine el sweep en vuelo.
 *
 * Uso tipico:
 *   const scheduler = createCleanupScheduler(repo, { intervalMs: 60_000 });
 *   // ...
 *   await scheduler.stop(); // en shutdown graceful.
 *
 * Intencionalmente simple: sin backoff ni jitter. En caso de que
 * dos procesos corran scheduler en paralelo, el UPDATE del repo
 * ya es idempotente (filtra claim_token IS NOT NULL) y no hay
 * duplicacion de efecto.
 *
 * Preserva requisitos R24: no toca sincronizacion stock 5 min ni
 * auto-confirm 2 min; es un cron NUEVO solo para claim_token.
 */
export interface CleanupSchedulerOptions {
  /** Default 60_000ms. Debe ser > claimTokenTtlMs del worker. */
  readonly intervalMs?: number;
  /** Callback con el count liberado. Se llama en cada sweep. */
  readonly onSweep?: (released: number) => void;
  /** Callback cuando el sweep arroja. Default: console.error. */
  readonly onError?: (err: unknown) => void;
}

export function createCleanupScheduler(
  outboxRepo: SapOutboxRepository,
  opts: CleanupSchedulerOptions = {},
): { readonly stop: () => Promise<void> } {
  const intervalMs = opts.intervalMs ?? 60_000;
  const onSweep = opts.onSweep;
  const onError =
    opts.onError ??

    ((err: unknown) => console.error('[sap-cleanup] sweep error', err));

  let running = false;
  let currentSweep: Promise<void> | null = null;
  let stopped = false;

  async function runOnce(): Promise<void> {
    if (stopped) return;
    if (running) return; // overlap guard; proximo tick lo toma.
    running = true;
    try {
      const released = await cleanupExpiredClaims(outboxRepo);
      if (onSweep) onSweep(released);
    } catch (err) {
      onError(err);
    } finally {
      running = false;
    }
  }

  const handle = setInterval(() => {
    currentSweep = runOnce();
  }, intervalMs);

  // Node-specific: evitar que el interval mantenga el proceso vivo
  // en contextos de test.
  if (typeof (handle as { unref?: () => unknown }).unref === 'function') {
    (handle as { unref: () => unknown }).unref();
  }

  async function stop(): Promise<void> {
    stopped = true;
    clearInterval(handle);
    if (currentSweep) {
      try {
        await currentSweep;
      } catch {
        /* ignore, onError ya reporto */
      }
    }
  }

  return { stop };
}

export type SapOutboxRealWorker = ReturnType<typeof createSapOutboxWorker>;

/**
 * Helper interno: convierte row crudo PG a `SapOutboxRecord`.
 * Duplicado intencional del helper interno del repo (que no es exportado).
 * TODO (R20): exportar `rowToRecord` desde el repo y usar el mismo helper.
 */
function rowToRecord(row: {
  id: string;
  aggregate_type: SapOutboxRecord['aggregateType'];
  aggregate_id: string;
  event_type: SapOutboxRecord['eventType'];
  payload: unknown;
  state: SapOutboxState;
  attempts: number;
  last_error: string | null;
  sap_doc_num: number | null;
  sap_response: unknown;
  idempotency_key: string;
  next_retry_at: Date | string | null;
  processed_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  // R24 P1.B — opcionales por compat con ambientes pre-039.
  claim_token?: string | null;
  claim_expires_at?: Date | string | null;
  claim_worker_id?: string | null;
}): SapOutboxRecord {
  const toIso = (d: Date | string | null | undefined): string => {
    if (d == null) return new Date().toISOString();
    return typeof d === 'string' ? d : d.toISOString();
  };
  const toIsoN = (d: Date | string | null | undefined): string | null => {
    if (d == null) return null;
    return typeof d === 'string' ? d : d.toISOString();
  };
  return {
    id: row.id,
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    eventType: row.event_type,
    payload: row.payload,
    state: row.state,
    attempts: row.attempts,
    lastError: row.last_error,
    sapDocNum: row.sap_doc_num,
    sapResponse: row.sap_response,
    idempotencyKey: row.idempotency_key,
    nextRetryAt: toIsoN(row.next_retry_at),
    processedAt: toIsoN(row.processed_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    claimToken: row.claim_token ?? null,
    claimExpiresAt: toIsoN(row.claim_expires_at ?? null),
    claimWorkerId: row.claim_worker_id ?? null,
  };
}
