import type { Kysely } from 'kysely';
import type { DatabaseR14 } from '@shimano/db';

/**
 * Backorder (R14 Bloque B).
 *
 * Read-only API para el cliente + un método `resolve` que el flujo de reposición
 * (fuera de scope de Bloque B — reposición es un flow futuro) va a invocar
 * cuando llegue nuevo stock.
 *
 * Los inserts suceden en pedidos-tx.repository.ts al confirmar con split.
 */

export interface BackorderRecord {
  readonly id: string;
  readonly pedidoId: string;
  readonly pedidoLineaId: string;
  readonly sku: string;
  readonly qtyPendiente: number;
  readonly qtyCumplida: number;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
}

export interface BackorderRepoDeps {
  readonly db?: Kysely<DatabaseR14>;
}

const FIXTURE_BACKORDERS: readonly BackorderRecord[] = [
  {
    id: 'bo-fx-1',
    pedidoId: 'pedido-fx-001',
    pedidoLineaId: 'linea-fx-1',
    sku: 'SKU-DEMO-003',
    qtyPendiente: 5,
    qtyCumplida: 0,
    createdAt: new Date().toISOString(),
    resolvedAt: null,
  },
];

export function createBackorderRepository(deps: BackorderRepoDeps = {}) {
  const { db } = deps;
  const fixture = new Map<string, BackorderRecord>();
  for (const b of FIXTURE_BACKORDERS) fixture.set(b.id, { ...b });

  async function listByPedido(pedidoId: string): Promise<readonly BackorderRecord[]> {
    if (!db) {
      return Array.from(fixture.values())
        .filter((b) => b.pedidoId === pedidoId)
        .map((b) => ({ ...b }));
    }
    const rows = await db
      .selectFrom('backorder_items')
      .selectAll()
      .where('pedido_id', '=', pedidoId)
      .orderBy('created_at', 'asc')
      .execute();
    return rows.map((r) => ({
      id: r.id,
      pedidoId: r.pedido_id,
      pedidoLineaId: r.pedido_linea_id,
      sku: r.sku,
      qtyPendiente: r.qty_pendiente,
      qtyCumplida: r.qty_cumplida,
      createdAt: r.created_at.toISOString(),
      resolvedAt: r.resolved_at ? r.resolved_at.toISOString() : null,
    }));
  }

  async function listOpenBySku(sku: string): Promise<readonly BackorderRecord[]> {
    if (!db) {
      return Array.from(fixture.values())
        .filter((b) => b.sku === sku && !b.resolvedAt)
        .map((b) => ({ ...b }));
    }
    const rows = await db
      .selectFrom('backorder_items')
      .selectAll()
      .where('sku', '=', sku)
      .where('resolved_at', 'is', null)
      .orderBy('created_at', 'asc')
      .execute();
    return rows.map((r) => ({
      id: r.id,
      pedidoId: r.pedido_id,
      pedidoLineaId: r.pedido_linea_id,
      sku: r.sku,
      qtyPendiente: r.qty_pendiente,
      qtyCumplida: r.qty_cumplida,
      createdAt: r.created_at.toISOString(),
      resolvedAt: r.resolved_at ? r.resolved_at.toISOString() : null,
    }));
  }

  /**
   * R18 §10.3 — FIFO virtual BO -> ASIG.
   *
   * Cuando reaparece stock para un SKU, absorbe BOs en orden
   * created_at ASC hasta agotar el stock disponible (`newStockQty`).
   * Cada BO se actualiza:
   *   - qty_cumplida += min(qty_pendiente, remaining)
   *   - qty_pendiente -= cumplido
   *   - si qty_pendiente == 0 -> resolved_at = NOW()
   *
   * No reserva stock ni muta stock_snapshots aqui: eso lo hace el
   * caller (stockRepo.reserve) para mantener I5.
   */
  async function promoteBackordersFIFO(
    sku: string,
    newStockQty: number,
  ): Promise<{
    absorbed: Array<{ id: string; pedidoId: string; qty: number; resolved: boolean }>;
    remaining: number;
  }> {
    if (!Number.isFinite(newStockQty) || newStockQty <= 0) {
      return { absorbed: [], remaining: 0 };
    }
    const now = new Date().toISOString();
    let remaining = newStockQty;
    const absorbed: Array<{ id: string; pedidoId: string; qty: number; resolved: boolean }> = [];

    if (!db) {
      const open = Array.from(fixture.values())
        .filter((b) => b.sku === sku && !b.resolvedAt)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      for (const bo of open) {
        if (remaining <= 0) break;
        // Nota: `qty_pendiente` ya es decrementado en absorciones previas.
        // No restar `qty_cumplida` de nuevo (eso lo duplicaria).
        const outstanding = bo.qtyPendiente;
        if (outstanding <= 0) continue;
        const take = Math.min(outstanding, remaining);
        const updated: BackorderRecord = {
          ...bo,
          qtyCumplida: bo.qtyCumplida + take,
          qtyPendiente: bo.qtyPendiente - take,
          resolvedAt: bo.qtyPendiente - take === 0 ? now : null,
        };
        fixture.set(bo.id, updated);
        absorbed.push({
          id: bo.id,
          pedidoId: bo.pedidoId,
          qty: take,
          resolved: updated.resolvedAt !== null,
        });
        remaining -= take;
      }
      return { absorbed, remaining };
    }

    return db.transaction().execute(async (trx) => {
      const rows = await trx
        .selectFrom('backorder_items')
        .selectAll()
        .where('sku', '=', sku)
        .where('resolved_at', 'is', null)
        .orderBy('created_at', 'asc')
        .forUpdate()
        .execute();
      for (const bo of rows) {
        if (remaining <= 0) break;
        // `qty_pendiente` ya refleja lo que falta absorber.
        const outstanding = bo.qty_pendiente;
        if (outstanding <= 0) continue;
        const take = Math.min(outstanding, remaining);
        const newCumplida = bo.qty_cumplida + take;
        const newPendiente = bo.qty_pendiente - take;
        const resolve = newPendiente === 0;
        await trx
          .updateTable('backorder_items')
          .set({
            qty_cumplida: newCumplida,
            qty_pendiente: newPendiente,
            resolved_at: resolve ? now : null,
          })
          .where('id', '=', bo.id)
          .execute();
        absorbed.push({
          id: bo.id,
          pedidoId: bo.pedido_id,
          qty: take,
          resolved: resolve,
        });
        remaining -= take;
      }
      return { absorbed, remaining };
    });
  }

  return {
    listByPedido,
    listOpenBySku,
    promoteBackordersFIFO,
    /** Reset limpio — para tests que necesitan state vacío. */
    _fixtureReset(): void {
      fixture.clear();
    },
    /** Reset con los fixtures seed por defecto (para catálogo demo). */
    _fixtureSeed(): void {
      fixture.clear();
      for (const b of FIXTURE_BACKORDERS) fixture.set(b.id, { ...b });
    },
    _fixtureAdd(rec: BackorderRecord): void {
      fixture.set(rec.id, { ...rec });
    },
  };
}

export type BackorderRepository = ReturnType<typeof createBackorderRepository>;
