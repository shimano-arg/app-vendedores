import type { Kysely, Transaction } from 'kysely';
import type { Database, QuarantineReason } from '@shimano/db';

/**
 * R18 Frente C §10.4 — repo del `ref_healing_quarantine`.
 *
 * Uso NO destructivo: cuando ref-healing detecta un SKU inexistente,
 * renombrado, o pedido huerfano, se MUEVE la fila a este log + se marca
 * el campo original como `null` (si aplica). Nunca se borra.
 */

type Trx = Transaction<Database> | Kysely<Database>;

export interface QuarantineRecord {
  readonly id: string;
  readonly sourceTable: string;
  readonly sourceRowId: string;
  readonly reasonCode: QuarantineReason;
  readonly details: unknown;
  readonly resolvedAt: string | null;
  readonly resolvedBy: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface QuarantineInput {
  readonly sourceTable: string;
  readonly sourceRowId: string;
  readonly reasonCode: QuarantineReason;
  readonly details: unknown;
}

function nextId(): string {
  return `quar-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function isoNow(): string {
  return new Date().toISOString();
}

export function createQuarantineRepository(deps: { db?: Kysely<Database> } = {}) {
  const { db } = deps;
  const fixture = new Map<string, QuarantineRecord>();

  async function quarantine(input: QuarantineInput, trx?: Trx): Promise<QuarantineRecord> {
    const now = isoNow();
    const executor = trx ?? db;
    if (!executor) {
      const id = nextId();
      const rec: QuarantineRecord = {
        id,
        sourceTable: input.sourceTable,
        sourceRowId: input.sourceRowId,
        reasonCode: input.reasonCode,
        details: input.details,
        resolvedAt: null,
        resolvedBy: null,
        createdAt: now,
        updatedAt: now,
      };
      fixture.set(id, rec);
      return rec;
    }
    const row = await executor
      .insertInto('ref_healing_quarantine')
      .values({
        source_table: input.sourceTable,
        source_row_id: input.sourceRowId,
        reason_code: input.reasonCode,
        details: input.details as never,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return rowToRecord(row);
  }

  async function list(opts: { resolved?: boolean; limit?: number } = {}): Promise<
    readonly QuarantineRecord[]
  > {
    const limit = opts.limit ?? 100;
    if (!db) {
      return Array.from(fixture.values())
        .filter((r) => {
          if (opts.resolved === true) return r.resolvedAt !== null;
          if (opts.resolved === false) return r.resolvedAt === null;
          return true;
        })
        .slice(0, limit);
    }
    let qb = db.selectFrom('ref_healing_quarantine').selectAll().orderBy('created_at', 'desc');
    if (opts.resolved === true) qb = qb.where('resolved_at', 'is not', null);
    if (opts.resolved === false) qb = qb.where('resolved_at', 'is', null);
    const rows = await qb.limit(limit).execute();
    return rows.map(rowToRecord);
  }

  async function resolve(id: string, by: string): Promise<QuarantineRecord | null> {
    const now = isoNow();
    if (!db) {
      const r = fixture.get(id);
      if (!r) return null;
      const updated: QuarantineRecord = {
        ...r,
        resolvedAt: now,
        resolvedBy: by,
        updatedAt: now,
      };
      fixture.set(id, updated);
      return updated;
    }
    const row = await db
      .updateTable('ref_healing_quarantine')
      .set({ resolved_at: now, resolved_by: by })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row ? rowToRecord(row) : null;
  }

  return {
    quarantine,
    list,
    resolve,
    _fixtureReset(): void {
      fixture.clear();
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
  source_table: string;
  source_row_id: string;
  reason_code: QuarantineReason;
  details: unknown;
  resolved_at: Date | string | null;
  resolved_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}): QuarantineRecord {
  return {
    id: row.id,
    sourceTable: row.source_table,
    sourceRowId: row.source_row_id,
    reasonCode: row.reason_code,
    details: row.details,
    resolvedAt: toIsoNullable(row.resolved_at),
    resolvedBy: row.resolved_by,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export type QuarantineRepository = ReturnType<typeof createQuarantineRepository>;
