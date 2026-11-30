import type { Kysely } from 'kysely';
import type { DatabaseR14 } from '@shimano/db';
import {
  createStockRepository,
  InsufficientStockError,
  type StockRepository,
} from './stock.repository.js';

/**
 * Stock Asignado (R14 Bloque B).
 *
 * I9: la asignación es MANUAL (admin). Decrementa libre, incrementa reservado.
 * No es resultado automático del split.
 *
 * Operaciones:
 *   - assign(pedidoLineaId, sku, qty, byUserId) → reserva stock + crea stock_asignado.
 *   - release(asigId)                            → libera stock + cierra ASIG.
 *   - listByPedido(pedidoId)                     → read.
 */

export interface AsigAssignInput {
  readonly pedidoId: string;
  readonly pedidoLineaId: string;
  readonly sku: string;
  readonly deposito?: string;
  readonly qty: number;
  readonly byUserId: string;
  readonly isAdmin: boolean;
}

export interface AsigRecord {
  readonly id: string;
  readonly pedidoId: string;
  readonly pedidoLineaId: string;
  readonly sku: string;
  readonly deposito: string;
  readonly qtyAsignada: number;
  readonly qtyEntregada: number;
  readonly assignedBy: string;
  readonly assignedAt: string;
  readonly releasedAt: string | null;
}

export class AsigPermissionError extends Error {
  readonly code = 'asig_permission_denied';
  constructor(detail?: string) {
    super(`asig_permission_denied${detail ? `: ${detail}` : ''}`);
  }
}

export class AsigNotFoundError extends Error {
  readonly code = 'asig_not_found';
  constructor(id: string) {
    super(`asig_not_found id=${id}`);
  }
}

export interface AsigRepoDeps {
  readonly db?: Kysely<DatabaseR14>;
  readonly stockRepo?: StockRepository;
}

interface FixtureAsig {
  id: string;
  pedidoId: string;
  pedidoLineaId: string;
  sku: string;
  deposito: string;
  qtyAsignada: number;
  qtyEntregada: number;
  assignedBy: string;
  assignedAt: string;
  releasedAt: string | null;
}

export function createAsigRepository(deps: AsigRepoDeps = {}) {
  const { db } = deps;
  const stockRepo = deps.stockRepo ?? createStockRepository(db ? { db } : {});
  const fixtureAsigs = new Map<string, FixtureAsig>();

  async function assign(input: AsigAssignInput): Promise<AsigRecord> {
    if (!input.isAdmin) throw new AsigPermissionError('asig_requires_admin');
    const deposito = input.deposito ?? '11';

    if (!db) {
      // Fixture: valida stock antes.
      const disp = await stockRepo.getDisponible(input.sku, deposito);
      if (disp < input.qty) {
        throw new InsufficientStockError(input.sku, deposito, input.qty, disp);
      }
      await stockRepo.reserve(input.sku, deposito, input.qty);
      const rec: FixtureAsig = {
        id: `asig-${crypto.randomUUID()}`,
        pedidoId: input.pedidoId,
        pedidoLineaId: input.pedidoLineaId,
        sku: input.sku,
        deposito,
        qtyAsignada: input.qty,
        qtyEntregada: 0,
        assignedBy: input.byUserId,
        assignedAt: new Date().toISOString(),
        releasedAt: null,
      };
      fixtureAsigs.set(rec.id, rec);
      return { ...rec };
    }

    return db.transaction().execute(async (trx) => {
      await stockRepo.reserve(input.sku, deposito, input.qty, trx);
      const row = await trx
        .insertInto('stock_asignado')
        .values({
          pedido_id: input.pedidoId,
          pedido_linea_id: input.pedidoLineaId,
          sku: input.sku,
          deposito,
          qty_asignada: input.qty,
          qty_entregada: 0,
          assigned_by: input.byUserId,
        })
        .returning([
          'id',
          'pedido_id',
          'pedido_linea_id',
          'sku',
          'deposito',
          'qty_asignada',
          'qty_entregada',
          'assigned_by',
          'assigned_at',
          'released_at',
        ])
        .executeTakeFirstOrThrow();
      // Marcar línea como ASIG (origen).
      await trx
        .updateTable('pedido_lineas')
        .set({ estado: 'asig', origen: 'asig' })
        .where('id', '=', input.pedidoLineaId)
        .execute();
      return {
        id: row.id,
        pedidoId: row.pedido_id,
        pedidoLineaId: row.pedido_linea_id,
        sku: row.sku,
        deposito: row.deposito,
        qtyAsignada: row.qty_asignada,
        qtyEntregada: row.qty_entregada,
        assignedBy: row.assigned_by,
        assignedAt: row.assigned_at.toISOString(),
        releasedAt: row.released_at ? row.released_at.toISOString() : null,
      };
    });
  }

  async function release(asigId: string, opts: { isAdmin: boolean }): Promise<void> {
    if (!opts.isAdmin) throw new AsigPermissionError('asig_requires_admin');

    if (!db) {
      const rec = fixtureAsigs.get(asigId);
      if (!rec) throw new AsigNotFoundError(asigId);
      if (rec.releasedAt) return;
      const pendiente = rec.qtyAsignada - rec.qtyEntregada;
      if (pendiente > 0) {
        await stockRepo.release(rec.sku, rec.deposito, pendiente);
      }
      rec.releasedAt = new Date().toISOString();
      return;
    }

    await db.transaction().execute(async (trx) => {
      const rec = await trx
        .selectFrom('stock_asignado')
        .selectAll()
        .where('id', '=', asigId)
        .forUpdate()
        .executeTakeFirst();
      if (!rec) throw new AsigNotFoundError(asigId);
      if (rec.released_at) return;
      const pendiente = rec.qty_asignada - rec.qty_entregada;
      if (pendiente > 0) {
        await stockRepo.release(rec.sku, rec.deposito, pendiente, trx);
      }
      await trx
        .updateTable('stock_asignado')
        .set({ released_at: new Date().toISOString() })
        .where('id', '=', asigId)
        .execute();
    });
  }

  async function listByPedido(pedidoId: string): Promise<readonly AsigRecord[]> {
    if (!db) {
      return Array.from(fixtureAsigs.values())
        .filter((a) => a.pedidoId === pedidoId)
        .map((a) => ({ ...a }));
    }
    const rows = await db
      .selectFrom('stock_asignado')
      .selectAll()
      .where('pedido_id', '=', pedidoId)
      .orderBy('assigned_at', 'asc')
      .execute();
    return rows.map((r) => ({
      id: r.id,
      pedidoId: r.pedido_id,
      pedidoLineaId: r.pedido_linea_id,
      sku: r.sku,
      deposito: r.deposito,
      qtyAsignada: r.qty_asignada,
      qtyEntregada: r.qty_entregada,
      assignedBy: r.assigned_by,
      assignedAt: r.assigned_at.toISOString(),
      releasedAt: r.released_at ? r.released_at.toISOString() : null,
    }));
  }

  async function getById(id: string): Promise<AsigRecord | null> {
    if (!db) {
      const rec = fixtureAsigs.get(id);
      return rec ? { ...rec } : null;
    }
    const row = await db
      .selectFrom('stock_asignado')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) return null;
    return {
      id: row.id,
      pedidoId: row.pedido_id,
      pedidoLineaId: row.pedido_linea_id,
      sku: row.sku,
      deposito: row.deposito,
      qtyAsignada: row.qty_asignada,
      qtyEntregada: row.qty_entregada,
      assignedBy: row.assigned_by,
      assignedAt: row.assigned_at.toISOString(),
      releasedAt: row.released_at ? row.released_at.toISOString() : null,
    };
  }

  return {
    assign,
    release,
    listByPedido,
    getById,
    _fixtureReset(): void {
      fixtureAsigs.clear();
    },
  };
}

export type AsigRepository = ReturnType<typeof createAsigRepository>;
