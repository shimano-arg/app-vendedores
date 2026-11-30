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

  return {
    listByPedido,
    listOpenBySku,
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
