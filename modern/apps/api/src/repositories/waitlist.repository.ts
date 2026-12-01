import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import type { DatabaseR14 } from '@shimano/db';

/**
 * Waitlist (R14 Bloque B).
 *
 * I3: la Waitlist NO reserva stock. Es pre-carga del vendedor; al materializar
 * dispara la creación de un pedido (que pasa por el flujo normal confirm).
 */

export interface WaitlistItemInput {
  readonly sku: string;
  readonly cantidad: number;
  readonly precioUnitario: number;
}

export interface WaitlistCreateInput {
  readonly vendedorId: string;
  readonly clienteId: string;
  readonly items: ReadonlyArray<WaitlistItemInput>;
  readonly notas?: string;
}

export interface WaitlistRecord {
  readonly id: string;
  readonly vendedorId: string;
  readonly clienteId: string;
  readonly notas: string | null;
  readonly createdAt: string;
  readonly materializedPedidoId: string | null;
  readonly materializedAt: string | null;
  readonly items: ReadonlyArray<{
    readonly id: string;
    readonly sku: string;
    readonly cantidad: number;
    readonly precioUnitario: number;
  }>;
}

export class WaitlistNotFoundError extends Error {
  readonly code = 'waitlist_not_found';
  constructor(waitlistId: string) {
    super(`waitlist_not_found id=${waitlistId}`);
  }
}

export class WaitlistAccessDeniedError extends Error {
  readonly code = 'waitlist_access_denied';
  constructor(waitlistId: string) {
    super(`waitlist_access_denied id=${waitlistId}`);
  }
}

export class WaitlistAlreadyMaterializedError extends Error {
  readonly code = 'waitlist_already_materialized';
  constructor(waitlistId: string) {
    super(`waitlist_already_materialized id=${waitlistId}`);
  }
}

export interface WaitlistRepoDeps {
  readonly db?: Kysely<DatabaseR14>;
}

interface FixtureWaitlist {
  id: string;
  vendedorId: string;
  clienteId: string;
  notas: string | null;
  createdAt: string;
  materializedPedidoId: string | null;
  materializedAt: string | null;
  items: Array<{ id: string; sku: string; cantidad: number; precioUnitario: number }>;
}

export function createWaitlistRepository(deps: WaitlistRepoDeps = {}) {
  const { db } = deps;
  const fixture = new Map<string, FixtureWaitlist>();

  async function create(input: WaitlistCreateInput): Promise<WaitlistRecord> {
    if (!db) {
      const id = `waitlist-${crypto.randomUUID()}`;
      const rec: FixtureWaitlist = {
        id,
        vendedorId: input.vendedorId,
        clienteId: input.clienteId,
        notas: input.notas ?? null,
        createdAt: new Date().toISOString(),
        materializedPedidoId: null,
        materializedAt: null,
        items: input.items.map((it) => ({
          id: `witem-${crypto.randomUUID()}`,
          sku: it.sku,
          cantidad: it.cantidad,
          precioUnitario: it.precioUnitario,
        })),
      };
      fixture.set(id, rec);
      return cloneRec(rec);
    }

    return db.transaction().execute(async (trx) => {
      const header = await trx
        .insertInto('waitlists')
        .values({
          vendedor_id: input.vendedorId,
          cliente_id: input.clienteId,
          notas: input.notas ?? null,
        })
        .returning(['id', 'created_at'])
        .executeTakeFirstOrThrow();
      const items = await trx
        .insertInto('waitlist_items')
        .values(
          input.items.map((it) => ({
            waitlist_id: header.id,
            sku: it.sku,
            cantidad: it.cantidad,
            precio_unitario: it.precioUnitario,
          })),
        )
        .returning(['id', 'sku', 'cantidad', 'precio_unitario'])
        .execute();
      return {
        id: header.id,
        vendedorId: input.vendedorId,
        clienteId: input.clienteId,
        notas: input.notas ?? null,
        createdAt: header.created_at.toISOString(),
        materializedPedidoId: null,
        materializedAt: null,
        items: items.map((i) => ({
          id: i.id,
          sku: i.sku,
          cantidad: i.cantidad,
          precioUnitario: Number(i.precio_unitario),
        })),
      };
    });
  }

  async function getById(id: string): Promise<WaitlistRecord | null> {
    if (!db) {
      const rec = fixture.get(id);
      return rec ? cloneRec(rec) : null;
    }
    const header = await db.selectFrom('waitlists').selectAll().where('id', '=', id).executeTakeFirst();
    if (!header) return null;
    const items = await db
      .selectFrom('waitlist_items')
      .selectAll()
      .where('waitlist_id', '=', id)
      .orderBy('created_at', 'asc')
      .execute();
    return {
      id: header.id,
      vendedorId: header.vendedor_id,
      clienteId: header.cliente_id,
      notas: header.notas,
      createdAt: header.created_at.toISOString(),
      materializedPedidoId: header.materialized_pedido_id,
      materializedAt: header.materialized_at ? header.materialized_at.toISOString() : null,
      items: items.map((i) => ({
        id: i.id,
        sku: i.sku,
        cantidad: i.cantidad,
        precioUnitario: Number(i.precio_unitario),
      })),
    };
  }

  async function listByVendor(byVendorKey: string | null, isAdmin: boolean): Promise<readonly WaitlistRecord[]> {
    if (byVendorKey === null && !isAdmin) return [];
    if (!db) {
      const arr = Array.from(fixture.values()).filter((w) => isAdmin || w.vendedorId === byVendorKey);
      return arr.map(cloneRec);
    }
    let q = db.selectFrom('waitlists').select(['id']).orderBy('created_at', 'desc').limit(100);
    if (byVendorKey !== null) q = q.where('vendedor_id', '=', byVendorKey);
    const headers = await q.execute();
    const out: WaitlistRecord[] = [];
    for (const h of headers) {
      const r = await getById(h.id);
      if (r) out.push(r);
    }
    return out;
  }

  /**
   * Marca como materializada. NO crea el pedido — eso lo hace pedidos-tx.
   * Esta función se llama DENTRO de la misma transacción de create pedido,
   * o después idempotente.
   */
  async function markMaterialized(
    waitlistId: string,
    pedidoId: string,
    opts: { byVendorKey: string | null; isAdmin: boolean },
  ): Promise<void> {
    if (!db) {
      const rec = fixture.get(waitlistId);
      if (!rec) throw new WaitlistNotFoundError(waitlistId);
      if (!opts.isAdmin && rec.vendedorId !== opts.byVendorKey) {
        throw new WaitlistAccessDeniedError(waitlistId);
      }
      if (rec.materializedPedidoId && rec.materializedPedidoId !== pedidoId) {
        throw new WaitlistAlreadyMaterializedError(waitlistId);
      }
      rec.materializedPedidoId = pedidoId;
      rec.materializedAt = new Date().toISOString();
      return;
    }
    await db.transaction().execute(async (trx) => {
      const rec = await trx
        .selectFrom('waitlists')
        .selectAll()
        .where('id', '=', waitlistId)
        .forUpdate()
        .executeTakeFirst();
      if (!rec) throw new WaitlistNotFoundError(waitlistId);
      if (!opts.isAdmin && rec.vendedor_id !== opts.byVendorKey) {
        throw new WaitlistAccessDeniedError(waitlistId);
      }
      if (rec.materialized_pedido_id && rec.materialized_pedido_id !== pedidoId) {
        throw new WaitlistAlreadyMaterializedError(waitlistId);
      }
      await trx
        .updateTable('waitlists')
        .set({
          materialized_pedido_id: pedidoId,
          materialized_at: new Date().toISOString(),
        })
        .where('id', '=', waitlistId)
        .execute();
    });
  }

  /**
   * R18 §10.2 — Lista waitlists NO materializadas con created_at
   * mas viejo que `olderDays`.
   *
   * CRITICO (feedback project_lista_espera_no_compromete):
   *   - Lista de Espera NO compromete stock. El TTL aqui es DETECCION,
   *     no limpieza destructiva. El caller decide:
   *       (a) notificar al vendedor (mas probable para este contrato),
   *       (b) archivar el waitlist (fuera de scope),
   *       (c) descartar (requiere OK explicito).
   *   - NO se confunde con "Stock Asignado 7d" (regla distinta,
   *     project_prevenir_sobreasig_y_waitlists_huerfanas).
   */
  async function listStaleWaitlists(opts: {
    olderDays: number;
    limit?: number;
  }): Promise<readonly WaitlistRecord[]> {
    const limit = opts.limit ?? 100;
    if (!Number.isFinite(opts.olderDays) || opts.olderDays <= 0) return [];
    const cutoff = new Date(Date.now() - opts.olderDays * 86_400_000).toISOString();
    if (!db) {
      const arr = Array.from(fixture.values())
        .filter((w) => w.materializedPedidoId === null && w.createdAt < cutoff)
        .slice(0, limit);
      return arr.map(cloneRec);
    }
    const rows = await db
      .selectFrom('waitlists')
      .select(['id'])
      .where('materialized_pedido_id', 'is', null)
      .where('created_at', '<', sql<Date>`${cutoff}::timestamptz`)
      .orderBy('created_at', 'asc')
      .limit(limit)
      .execute();
    const out: WaitlistRecord[] = [];
    for (const r of rows) {
      const w = await getById(r.id);
      if (w) out.push(w);
    }
    return out;
  }

  return {
    create,
    getById,
    listByVendor,
    markMaterialized,
    listStaleWaitlists,
    _fixtureReset(): void {
      fixture.clear();
    },
    /**
     * Fixture-only helper para tests: backdatea createdAt del waitlist.
     * No-op en DB-mode.
     */
    _fixtureBackdate(id: string, daysAgo: number): void {
      const w = fixture.get(id);
      if (!w) return;
      w.createdAt = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
    },
  };
}

function cloneRec(rec: {
  id: string;
  vendedorId: string;
  clienteId: string;
  notas: string | null;
  createdAt: string;
  materializedPedidoId: string | null;
  materializedAt: string | null;
  items: Array<{ id: string; sku: string; cantidad: number; precioUnitario: number }>;
}): WaitlistRecord {
  return {
    id: rec.id,
    vendedorId: rec.vendedorId,
    clienteId: rec.clienteId,
    notas: rec.notas,
    createdAt: rec.createdAt,
    materializedPedidoId: rec.materializedPedidoId,
    materializedAt: rec.materializedAt,
    items: rec.items.map((i) => ({ ...i })),
  };
}

export type WaitlistRepository = ReturnType<typeof createWaitlistRepository>;
