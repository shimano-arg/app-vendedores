import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import type { DatabaseR14 } from '@shimano/db';
import {
  computePlannerColumn,
  type PlannerCard,
  type PlannerColumn,
  type PlannerQuery,
} from '@shimano/shared';
import type { PedidosTxRepository } from './pedidos-tx.repository.js';

/**
 * R15 Bloque C §9 — Planner (módulo 17).
 *
 * Repositorio de lectura que genera las cards del Kanban desde:
 *   - PG: vista `v_planner_pedidos` (migration 018).
 *   - fixture: consume `pedidosTxRepo.listByVendor` + aplica `computePlannerColumn`
 *     para determinar la columna.
 *
 * Reglas de scope (defense-in-depth):
 *   - admin: ve todo.
 *   - vendedor/vde: filtra por `auth.vendorKey`.
 *   - Si el caller pasa `vendedor` en el query y NO es admin, debe coincidir
 *     con su `vendorKey` (gate en la route).
 */

export interface PlannerRepoDeps {
  readonly db?: Kysely<DatabaseR14>;
  readonly pedidosTxRepo: PedidosTxRepository;
}

export interface PlannerListInput {
  readonly query: PlannerQuery;
  readonly byVendorKey: string | null;
  readonly isAdmin: boolean;
}

export function createPlannerRepository(deps: PlannerRepoDeps) {
  const { db, pedidosTxRepo } = deps;

  /**
   * Lista las cards del Planner con los filtros aplicados.
   */
  async function listCards(input: PlannerListInput): Promise<readonly PlannerCard[]> {
    const { query, byVendorKey, isAdmin } = input;
    const scope = resolveScope(byVendorKey, isAdmin, query.vendedor);
    if (scope.denied) return [];

    if (!db) {
      return listCardsFixture(pedidosTxRepo, scope.vendorFilter, query);
    }

    let q = db
      .selectFrom('v_planner_pedidos' as never)
      .select([
        'pedido_id',
        'vendedor_id',
        'cliente_id',
        'state',
        'doc_num',
        'order_number',
        'source',
        'confirmed_at',
        'created_at',
        'updated_at',
        'lines_count',
        'total_qty_open',
        'total_qty_invoiced',
        'total_bruto_ars',
        'has_backorder_line',
        'has_asig_line',
        'planner_column',
      ] as never)
      .orderBy('created_at', 'desc')
      .limit(500);
    if (scope.vendorFilter) {
      q = q.where('vendedor_id' as never, '=', scope.vendorFilter as never);
    }
    if (query.from) {
      q = q.where('created_at' as never, '>=', `${query.from}T00:00:00.000Z` as never);
    }
    if (query.to) {
      q = q.where('created_at' as never, '<=', `${query.to}T23:59:59.999Z` as never);
    }
    if (query.column) {
      q = q.where('planner_column' as never, '=', query.column as never);
    }
    const rows = (await q.execute()) as unknown as readonly {
      pedido_id: string;
      vendedor_id: string;
      cliente_id: string;
      state: string;
      doc_num: number | null;
      order_number: number | null;
      source: string;
      confirmed_at: string | null;
      created_at: string;
      updated_at: string;
      lines_count: number;
      total_qty_open: number;
      total_qty_invoiced: number;
      total_bruto_ars: string;
      has_backorder_line: boolean;
      has_asig_line: boolean;
      planner_column: string;
    }[];
    return rows.map((r) => ({
      pedidoId: r.pedido_id,
      vendedorId: r.vendedor_id,
      clienteId: r.cliente_id,
      state: r.state as PlannerCard['state'],
      column: r.planner_column as PlannerColumn,
      docNum: r.doc_num,
      orderNumber: r.order_number,
      source: r.source as PlannerCard['source'],
      linesCount: Number(r.lines_count ?? 0),
      totalQtyOpen: Number(r.total_qty_open ?? 0),
      totalQtyInvoiced: Number(r.total_qty_invoiced ?? 0),
      totalBrutoArs: Number(r.total_bruto_ars ?? 0),
      hasBackorderLine: !!r.has_backorder_line,
      hasAsigLine: !!r.has_asig_line,
      confirmedAt: toIso(r.confirmed_at),
      createdAt: toIso(r.created_at) ?? new Date(0).toISOString(),
      updatedAt: toIso(r.updated_at) ?? new Date(0).toISOString(),
    }));
    // Nota: `sql` import garantiza que el bundler respete kysely sin usar la query raw.
    void sql;
  }

  /**
   * Agrupa las cards por columna del Kanban.
   */
  async function board(input: PlannerListInput): Promise<{
    columns: Record<PlannerColumn, PlannerCard[]>;
    total: number;
    countByColumn: Record<PlannerColumn, number>;
    asOf: string;
  }> {
    const list = await listCards(input);
    const columns: Record<PlannerColumn, PlannerCard[]> = {
      lista_espera: [],
      oferta: [],
      ordenes: [],
      facturar: [],
      cobrado: [],
    };
    for (const card of list) {
      columns[card.column].push(card);
    }
    const countByColumn = Object.fromEntries(
      Object.entries(columns).map(([k, v]) => [k, v.length]),
    ) as Record<PlannerColumn, number>;
    return {
      columns,
      total: list.length,
      countByColumn,
      asOf: new Date().toISOString(),
    };
  }

  return {
    listCards,
    board,
  };
}

export type PlannerRepository = ReturnType<typeof createPlannerRepository>;

// ================================================================
// Helpers
// ================================================================

function resolveScope(
  byVendorKey: string | null,
  isAdmin: boolean,
  requestedVendor: string | undefined,
): { denied: boolean; vendorFilter: string | null } {
  if (isAdmin) {
    return { denied: false, vendorFilter: requestedVendor ?? null };
  }
  // Non-admin: fuerza su vendorKey.
  if (!byVendorKey) return { denied: true, vendorFilter: null };
  if (requestedVendor && requestedVendor !== byVendorKey) {
    // Querer ver pedidos de otro vendedor sin ser admin.
    return { denied: true, vendorFilter: null };
  }
  return { denied: false, vendorFilter: byVendorKey };
}

function toIso(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'string') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

async function listCardsFixture(
  pedidosTxRepo: PedidosTxRepository,
  vendorFilter: string | null,
  query: PlannerQuery,
): Promise<readonly PlannerCard[]> {
  const list = await pedidosTxRepo.listByVendor(vendorFilter, vendorFilter === null);
  const fromTs = query.from ? Date.parse(`${query.from}T00:00:00.000Z`) : Number.NEGATIVE_INFINITY;
  const toTs = query.to ? Date.parse(`${query.to}T23:59:59.999Z`) : Number.POSITIVE_INFINITY;
  const cards: PlannerCard[] = [];
  for (const p of list) {
    const createdTs = Date.parse(p.createdAt);
    if (!(createdTs >= fromTs && createdTs <= toTs)) continue;
    const column = computePlannerColumn({
      state: p.state as PlannerCard['state'],
      docNum: inferDocNum(p),
      lines: p.lineas.map((l) => ({
        estado: l.estado,
        qtyInvoiced: 0,
      })),
    });
    if (query.column && column !== query.column) continue;
    const lineasArr = p.lineas;
    const totalQtyOpen = lineasArr.reduce((acc, l) => acc + l.qtyOpen, 0);
    const totalBruto = lineasArr.reduce(
      (acc, l) => acc + l.cantidad * l.precioUnitario,
      0,
    );
    cards.push({
      pedidoId: p.id,
      vendedorId: p.vendedorId,
      clienteId: p.clienteId,
      state: p.state as PlannerCard['state'],
      column,
      docNum: inferDocNum(p),
      orderNumber: p.orderNumber ?? null,
      source: p.source,
      linesCount: lineasArr.length,
      totalQtyOpen,
      totalQtyInvoiced: 0,
      totalBrutoArs: Math.round(totalBruto * 100) / 100,
      hasBackorderLine: lineasArr.some((l) => l.estado === 'backorder'),
      hasAsigLine: lineasArr.some((l) => l.estado === 'asig'),
      confirmedAt: p.confirmedAt ?? null,
      createdAt: p.createdAt,
      updatedAt: p.createdAt,
    });
  }
  return cards;
}

function inferDocNum(_p: {
  readonly state: string;
  readonly source: string;
}): number | null {
  // En fixture no hay docNum; se infiere a null para que compute pase a 'oferta'
  // cuando esté confirmed. Un seed explícito puede setearlo via DB en integration.
  return null;
}
