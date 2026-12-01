import type { Kysely } from 'kysely';
import type { Database, PlannerColumnOverride } from '@shimano/db';

/**
 * R19 Frente B §8.f — Planner drag-drop persistido.
 *
 * Repositorio del overlay de posiciones (tabla `planner_positions`,
 * migration 033). No reemplaza v_planner_pedidos — es un overlay por
 * usuario que:
 *   - guarda `column_override` cuando el vendedor arrastra una card
 *     a otra columna (p.ej. de 'pending' a 'confirmado').
 *   - guarda `position_index` (float) para preservar orden intra-columna.
 *
 * Scope:
 *   - Por usuario: Pablo y Maria pueden tener la misma card en columnas
 *     distintas (sus views del Kanban son independientes).
 *   - Un pedido puede tener 0..N overlays (uno por usuario que lo movio).
 *
 * Fixture mode (sin db):
 *   - Map en memoria indexado por `user_uid + pedido_id`.
 */

export interface PlannerPositionRecord {
  readonly id: string;
  readonly userUid: string;
  readonly pedidoId: string;
  readonly columnOverride: PlannerColumnOverride | null;
  readonly positionIndex: number;
  readonly updatedByUid: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UpsertPositionInput {
  readonly userUid: string;
  readonly pedidoId: string;
  readonly columnOverride: PlannerColumnOverride | null;
  readonly positionIndex: number;
  readonly updatedByUid: string;
}

export interface PlannerPositionsRepoDeps {
  readonly db?: Kysely<Database>;
}

function nextId(): string {
  return `pp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isoNow(): string {
  return new Date().toISOString();
}

export function createPlannerPositionsRepository(deps: PlannerPositionsRepoDeps = {}) {
  const { db } = deps;
  const fixture = new Map<string, PlannerPositionRecord>();

  function fixtureKey(userUid: string, pedidoId: string): string {
    return `${userUid}::${pedidoId}`;
  }

  async function upsert(input: UpsertPositionInput): Promise<PlannerPositionRecord> {
    if (!input.userUid || !input.pedidoId || !input.updatedByUid) {
      throw new Error('invalid_upsert_input');
    }
    if (!db) {
      const k = fixtureKey(input.userUid, input.pedidoId);
      const now = isoNow();
      const existing = fixture.get(k);
      if (existing) {
        const updated: PlannerPositionRecord = {
          ...existing,
          columnOverride: input.columnOverride,
          positionIndex: input.positionIndex,
          updatedByUid: input.updatedByUid,
          updatedAt: now,
        };
        fixture.set(k, updated);
        return updated;
      }
      const created: PlannerPositionRecord = {
        id: nextId(),
        userUid: input.userUid,
        pedidoId: input.pedidoId,
        columnOverride: input.columnOverride,
        positionIndex: input.positionIndex,
        updatedByUid: input.updatedByUid,
        createdAt: now,
        updatedAt: now,
      };
      fixture.set(k, created);
      return created;
    }

    const row = await db
      .insertInto('planner_positions')
      .values({
        user_uid: input.userUid,
        pedido_id: input.pedidoId,
        column_override: input.columnOverride,
        position_index: input.positionIndex,
        updated_by_uid: input.updatedByUid,
      })
      .onConflict((oc) =>
        oc.columns(['user_uid', 'pedido_id']).doUpdateSet({
          column_override: input.columnOverride,
          position_index: input.positionIndex,
          updated_by_uid: input.updatedByUid,
        }),
      )
      .returningAll()
      .executeTakeFirstOrThrow();
    return rowToRecord(row);
  }

  async function listByUser(userUid: string): Promise<readonly PlannerPositionRecord[]> {
    if (!db) {
      return Array.from(fixture.values())
        .filter((p) => p.userUid === userUid)
        .sort((a, b) => a.positionIndex - b.positionIndex);
    }
    const rows = await db
      .selectFrom('planner_positions')
      .selectAll()
      .where('user_uid', '=', userUid)
      .orderBy('position_index', 'asc')
      .execute();
    return rows.map(rowToRecord);
  }

  async function getForUserPedido(
    userUid: string,
    pedidoId: string,
  ): Promise<PlannerPositionRecord | null> {
    if (!db) {
      return fixture.get(fixtureKey(userUid, pedidoId)) ?? null;
    }
    const row = await db
      .selectFrom('planner_positions')
      .selectAll()
      .where('user_uid', '=', userUid)
      .where('pedido_id', '=', pedidoId)
      .executeTakeFirst();
    return row ? rowToRecord(row) : null;
  }

  async function remove(userUid: string, pedidoId: string): Promise<boolean> {
    if (!db) {
      return fixture.delete(fixtureKey(userUid, pedidoId));
    }
    const r = await db
      .deleteFrom('planner_positions')
      .where('user_uid', '=', userUid)
      .where('pedido_id', '=', pedidoId)
      .executeTakeFirst();
    return (r?.numDeletedRows ?? 0n) > 0n;
  }

  return {
    upsert,
    listByUser,
    getForUserPedido,
    remove,
    _fixtureReset(): void {
      fixture.clear();
    },
    _fixtureSize(): number {
      return fixture.size;
    },
  };
}

export type PlannerPositionsRepository = ReturnType<typeof createPlannerPositionsRepository>;

function toIso(d: Date | string | null | undefined): string {
  if (d == null) return isoNow();
  return typeof d === 'string' ? d : d.toISOString();
}

function rowToRecord(row: {
  id: string;
  user_uid: string;
  pedido_id: string;
  column_override: PlannerColumnOverride | null;
  position_index: number;
  updated_by_uid: string;
  created_at: Date | string;
  updated_at: Date | string;
}): PlannerPositionRecord {
  return {
    id: row.id,
    userUid: row.user_uid,
    pedidoId: row.pedido_id,
    columnOverride: row.column_override,
    positionIndex: Number(row.position_index),
    updatedByUid: row.updated_by_uid,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}
