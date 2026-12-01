import type { Kysely, Transaction } from 'kysely';
import { sql } from 'kysely';
import type {
  Database,
  SapOutboxAggregate,
  SapOutboxEventType,
  SapOutboxState,
} from '@shimano/db';

/**
 * R18 Frente C §9 — Repositorio de la tabla `sap_outbox`.
 *
 * Patron Transactional Outbox:
 *   - `enqueue(trx, input)` se llama DENTRO de la transaccion donde se
 *     actualiza el agregado (ej: `pedidos.state='confirmed'`). Falla
 *     silenciosamente por idempotencia si (aggregate_type, aggregate_id,
 *     event_type) ya existe.
 *   - `claimPending(limit)` toma lote y lo marca sent (FOR UPDATE SKIP LOCKED
 *     en DB-mode).
 *   - `markAcknowledged(id, docNum, resp)` cierra OK.
 *   - `markAmbiguous(id, error)` deja reintentable con backoff.
 *   - `markFailed(id, error)` cierra KO.
 *
 * Idempotencia:
 *   - UNIQUE(aggregate_type, aggregate_id, event_type)
 *   - UNIQUE(idempotency_key)
 *
 * Fixture-mode:
 *   - Map in-memory. Preserva la misma semantica para tests sin PG.
 */

type Trx = Transaction<Database> | Kysely<Database>;

export interface SapOutboxRecord {
  readonly id: string;
  readonly aggregateType: SapOutboxAggregate;
  readonly aggregateId: string;
  readonly eventType: SapOutboxEventType;
  readonly payload: unknown;
  readonly state: SapOutboxState;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly sapDocNum: number | null;
  readonly sapResponse: unknown;
  readonly idempotencyKey: string;
  readonly nextRetryAt: string | null;
  readonly processedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface EnqueueInput {
  readonly aggregateType: SapOutboxAggregate;
  readonly aggregateId: string;
  readonly eventType: SapOutboxEventType;
  readonly payload: unknown;
  readonly idempotencyKey: string;
}

export interface EnqueueResult {
  readonly created: boolean;
  readonly record: SapOutboxRecord;
}

export class OutboxValidationError extends Error {
  readonly code = 'outbox_validation_error';
  constructor(message: string) {
    super(message);
  }
}

function nextId(): string {
  return `outbox-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isoNow(): string {
  return new Date().toISOString();
}

function validateInput(input: EnqueueInput): void {
  if (!input.aggregateType) throw new OutboxValidationError('missing_aggregate_type');
  if (!input.aggregateId || input.aggregateId.length > 128)
    throw new OutboxValidationError('invalid_aggregate_id');
  if (!input.eventType) throw new OutboxValidationError('missing_event_type');
  if (!input.idempotencyKey || input.idempotencyKey.length > 128)
    throw new OutboxValidationError('invalid_idempotency_key');
}

export interface SapOutboxRepoDeps {
  readonly db?: Kysely<Database>;
}

export function createSapOutboxRepository(deps: SapOutboxRepoDeps = {}) {
  const { db } = deps;
  const fixture = new Map<string, SapOutboxRecord>();
  // Index helpers para fixture.
  const byIdempotencyKey = new Map<string, string>(); // key -> id
  const byAggregateEvent = new Map<string, string>(); // "agg:id:event" -> id

  function fixtureKey(r: Pick<EnqueueInput, 'aggregateType' | 'aggregateId' | 'eventType'>): string {
    return `${r.aggregateType}:${r.aggregateId}:${r.eventType}`;
  }

  async function enqueue(input: EnqueueInput, trx?: Trx): Promise<EnqueueResult> {
    validateInput(input);
    const executor = trx ?? db;

    if (!executor) {
      // Fixture path.
      const aKey = fixtureKey(input);
      const existingId = byAggregateEvent.get(aKey);
      if (existingId) {
        const existing = fixture.get(existingId)!;
        return { created: false, record: existing };
      }
      if (byIdempotencyKey.has(input.idempotencyKey)) {
        const other = fixture.get(byIdempotencyKey.get(input.idempotencyKey)!)!;
        return { created: false, record: other };
      }
      const id = nextId();
      const now = isoNow();
      const rec: SapOutboxRecord = {
        id,
        aggregateType: input.aggregateType,
        aggregateId: input.aggregateId,
        eventType: input.eventType,
        payload: input.payload,
        state: 'pending',
        attempts: 0,
        lastError: null,
        sapDocNum: null,
        sapResponse: null,
        idempotencyKey: input.idempotencyKey,
        nextRetryAt: null,
        processedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      fixture.set(id, rec);
      byAggregateEvent.set(aKey, id);
      byIdempotencyKey.set(input.idempotencyKey, id);
      return { created: true, record: rec };
    }

    // DB path: INSERT ... ON CONFLICT DO NOTHING + re-select.
    const inserted = await executor
      .insertInto('sap_outbox')
      .values({
        aggregate_type: input.aggregateType,
        aggregate_id: input.aggregateId,
        event_type: input.eventType,
        payload: input.payload as never,
        state: 'pending' as const,
        attempts: 0,
        idempotency_key: input.idempotencyKey,
      })
      .onConflict((oc) =>
        oc.columns(['aggregate_type', 'aggregate_id', 'event_type']).doNothing(),
      )
      .returningAll()
      .executeTakeFirst();

    if (inserted) {
      return { created: true, record: rowToRecord(inserted) };
    }
    const existing = await executor
      .selectFrom('sap_outbox')
      .selectAll()
      .where('aggregate_type', '=', input.aggregateType)
      .where('aggregate_id', '=', input.aggregateId)
      .where('event_type', '=', input.eventType)
      .executeTakeFirstOrThrow();
    return { created: false, record: rowToRecord(existing) };
  }

  async function getById(id: string): Promise<SapOutboxRecord | null> {
    if (!db) return fixture.get(id) ?? null;
    const row = await db
      .selectFrom('sap_outbox')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ? rowToRecord(row) : null;
  }

  async function listByState(
    state: SapOutboxState,
    limit = 100,
  ): Promise<readonly SapOutboxRecord[]> {
    if (!db) {
      const arr = Array.from(fixture.values())
        .filter((r) => r.state === state)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return arr.slice(0, limit);
    }
    const rows = await db
      .selectFrom('sap_outbox')
      .selectAll()
      .where('state', '=', state)
      .orderBy('created_at', 'asc')
      .limit(limit)
      .execute();
    return rows.map(rowToRecord);
  }

  /**
   * Claim atomico: toma hasta `limit` filas en state=pending (o ambiguous
   * con next_retry_at <= now), las marca `sent`, y las devuelve. Usa
   * FOR UPDATE SKIP LOCKED para permitir workers en paralelo.
   */
  async function claimPending(limit = 10): Promise<readonly SapOutboxRecord[]> {
    if (!db) {
      const now = isoNow();
      const arr = Array.from(fixture.values())
        .filter((r) => {
          if (r.state === 'pending') return true;
          if (r.state === 'ambiguous' && r.nextRetryAt && r.nextRetryAt <= now) return true;
          return false;
        })
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(0, limit);
      // Marcar sent in-memory.
      for (const r of arr) {
        const updated: SapOutboxRecord = {
          ...r,
          state: 'sent',
          attempts: r.attempts + 1,
          updatedAt: now,
        };
        fixture.set(r.id, updated);
      }
      return arr.map((r) => fixture.get(r.id)!);
    }
    // DB-mode: transaccion con FOR UPDATE SKIP LOCKED.
    return db.transaction().execute(async (trx) => {
      const candidates = await trx
        .selectFrom('sap_outbox')
        .select(['id'])
        .where((eb) =>
          eb.or([
            eb('state', '=', 'pending'),
            eb.and([
              eb('state', '=', 'ambiguous'),
              eb('next_retry_at', '<=', sql<Date>`NOW()`),
            ]),
          ]),
        )
        .orderBy('created_at', 'asc')
        .limit(limit)
        .forUpdate()
        .skipLocked()
        .execute();
      if (candidates.length === 0) return [];
      const ids = candidates.map((c) => c.id);
      const updated = await trx
        .updateTable('sap_outbox')
        .set({
          state: 'sent' as const,
          attempts: sql<number>`attempts + 1`,
        })
        .where('id', 'in', ids)
        .returningAll()
        .execute();
      return updated.map(rowToRecord);
    });
  }

  async function markAcknowledged(
    id: string,
    docNum: number,
    response: unknown,
  ): Promise<SapOutboxRecord | null> {
    const now = isoNow();
    if (!db) {
      const r = fixture.get(id);
      if (!r) return null;
      const updated: SapOutboxRecord = {
        ...r,
        state: 'acknowledged',
        sapDocNum: docNum,
        sapResponse: response,
        processedAt: now,
        lastError: null,
        updatedAt: now,
      };
      fixture.set(id, updated);
      return updated;
    }
    const row = await db
      .updateTable('sap_outbox')
      .set({
        state: 'acknowledged' as const,
        sap_doc_num: docNum,
        sap_response: response as never,
        processed_at: now,
        last_error: null,
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? rowToRecord(row) : null;
  }

  async function markAmbiguous(
    id: string,
    error: string,
    retryDelayMs = 30_000,
  ): Promise<SapOutboxRecord | null> {
    const now = isoNow();
    const nextRetryAt = new Date(Date.now() + retryDelayMs).toISOString();
    if (!db) {
      const r = fixture.get(id);
      if (!r) return null;
      const updated: SapOutboxRecord = {
        ...r,
        state: 'ambiguous',
        lastError: error.slice(0, 2000),
        nextRetryAt,
        updatedAt: now,
      };
      fixture.set(id, updated);
      return updated;
    }
    const row = await db
      .updateTable('sap_outbox')
      .set({
        state: 'ambiguous' as const,
        last_error: error.slice(0, 2000),
        next_retry_at: nextRetryAt,
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? rowToRecord(row) : null;
  }

  async function markFailed(id: string, error: string): Promise<SapOutboxRecord | null> {
    const now = isoNow();
    if (!db) {
      const r = fixture.get(id);
      if (!r) return null;
      const updated: SapOutboxRecord = {
        ...r,
        state: 'failed',
        lastError: error.slice(0, 2000),
        processedAt: now,
        updatedAt: now,
      };
      fixture.set(id, updated);
      return updated;
    }
    const row = await db
      .updateTable('sap_outbox')
      .set({
        state: 'failed' as const,
        last_error: error.slice(0, 2000),
        processed_at: now,
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? rowToRecord(row) : null;
  }

  /**
   * Reconciliacion: encuentra outbox entries `sent` o `ambiguous` sin
   * `sap_doc_num` y cuyo created_at es > `olderThanMs` atras. El worker
   * puede intentar re-encaje via idempotency key.
   */
  async function listStuck(olderThanMs: number, limit = 50): Promise<readonly SapOutboxRecord[]> {
    const cutoff = new Date(Date.now() - olderThanMs).toISOString();
    if (!db) {
      return Array.from(fixture.values())
        .filter((r) => (r.state === 'sent' || r.state === 'ambiguous') && r.createdAt < cutoff)
        .slice(0, limit);
    }
    const rows = await db
      .selectFrom('sap_outbox')
      .selectAll()
      .where((eb) => eb.or([eb('state', '=', 'sent'), eb('state', '=', 'ambiguous')]))
      .where('created_at', '<', sql<Date>`${cutoff}::timestamptz`)
      .orderBy('created_at', 'asc')
      .limit(limit)
      .execute();
    return rows.map(rowToRecord);
  }

  return {
    enqueue,
    getById,
    listByState,
    claimPending,
    markAcknowledged,
    markAmbiguous,
    markFailed,
    listStuck,
    _fixtureReset(): void {
      fixture.clear();
      byIdempotencyKey.clear();
      byAggregateEvent.clear();
    },
    _fixtureSize(): number {
      return fixture.size;
    },
  };
}

function toIso(d: Date | string | null | undefined): string {
  if (d == null) return isoNow();
  return typeof d === 'string' ? d : d.toISOString();
}
function toIsoNullable(d: Date | string | null | undefined): string | null {
  if (d == null) return null;
  return typeof d === 'string' ? d : d.toISOString();
}

function rowToRecord(row: {
  id: string;
  aggregate_type: SapOutboxAggregate;
  aggregate_id: string;
  event_type: SapOutboxEventType;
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
}): SapOutboxRecord {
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
    nextRetryAt: toIsoNullable(row.next_retry_at),
    processedAt: toIsoNullable(row.processed_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export type SapOutboxRepository = ReturnType<typeof createSapOutboxRepository>;
