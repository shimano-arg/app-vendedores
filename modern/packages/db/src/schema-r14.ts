import type { ColumnType, Generated } from 'kysely';
import type { Database as BaseDatabase } from './schema.js';

/**
 * Extensión del schema para R14 Bloque B (transaccional).
 *
 * Diseño: no se duplica la tabla `pedidos` ni `pedido_lineas` (I7 — único
 * source of truth). Se agregan columnas via ALTER TABLE y se declaran acá
 * las columnas nuevas; las tablas satélite (stock_asignado, backorder_items,
 * waitlists, reparto_items) sí son nuevas.
 *
 * Convención: snake_case en columnas, camelCase en código vía mapper manual.
 */

// -------- Extensiones a pedidos --------

export type PedidoSource = 'app' | 'sap' | 'asig' | 'waitlist' | 'reparto';
export type PedidoState =
  | 'draft'
  | 'pending'
  | 'confirmed'
  | 'backorder'
  | 'invoiced'
  | 'cancelled';

export interface PedidoR14Table {
  id: Generated<string>;
  vendedor_id: string;
  cliente_id: string;
  state: ColumnType<PedidoState, PedidoState | undefined, PedidoState>;
  doc_num: ColumnType<number | null, number | null | undefined, number | null>;
  notas: ColumnType<string | null, string | null | undefined, string | null>;
  // ---- R14 Bloque B ----
  order_number: ColumnType<number | null, number | null | undefined, number | null>;
  sync_batch_id: ColumnType<string | null, string | null | undefined, string | null>;
  confirmed_at: ColumnType<Date | null, string | null | undefined, string | null>;
  source: ColumnType<PedidoSource, PedidoSource | undefined, PedidoSource>;
  // ---- R24 P11.G — Optimistic lock version ----
  commit_version: ColumnType<number, number | undefined, number>;
  // ----------------------
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

// -------- Extensiones a pedido_lineas --------

export type PedidoLineaEstado =
  | 'pending'
  | 'confirmed'
  | 'backorder'
  | 'asig'
  | 'invoiced'
  | 'cancelled'
  | 'recycled';

export interface PedidoLineaR14Table {
  id: Generated<string>;
  pedido_id: string;
  sku: string;
  cantidad: number;
  precio_unitario: ColumnType<string, number | string, number | string>;
  origen: ColumnType<'app' | 'sap' | 'asig' | null, 'app' | 'sap' | 'asig' | null | undefined, 'app' | 'sap' | 'asig' | null>;
  // ---- R14 Bloque B ----
  estado: ColumnType<PedidoLineaEstado, PedidoLineaEstado | undefined, PedidoLineaEstado>;
  qty_open: number;
  qty_invoiced: ColumnType<number, number | undefined, number>;
  qty_cancelled: ColumnType<number, number | undefined, number>;
  qty_recycled: ColumnType<number, number | undefined, number>;
  parent_line_id: ColumnType<string | null, string | null | undefined, string | null>;
  // ---- R19 Frente B ----
  // FIFO index para promocion BO→ASIG (migration 036). NULL si nunca
  // paso por backorder. Se setea al entrar a estado='backorder'.
  fifo_index: ColumnType<number | null, number | null | undefined, number | null>;
  // ----------------------
  created_at: ColumnType<Date, string | undefined, never>;
}

// -------- Nuevas tablas --------

export interface StockAsignadoTable {
  id: Generated<string>;
  pedido_id: string;
  pedido_linea_id: string;
  sku: string;
  deposito: ColumnType<string, string | undefined, string>;
  qty_asignada: number;
  qty_entregada: ColumnType<number, number | undefined, number>;
  assigned_by: string;
  assigned_at: ColumnType<Date, string | undefined, never>;
  released_at: ColumnType<Date | null, string | null | undefined, string | null>;
  // R24 P11.D — causa de la liberacion (ej. 'wl_expired').
  released_reason: ColumnType<string | null, string | null | undefined, string | null>;
  // R24 P11.H — TTL moderno.
  // state: 'activo' | 'expired' | 'released'. Backfill en migracion 041.
  state: ColumnType<'activo' | 'expired' | 'released', 'activo' | 'expired' | 'released' | undefined, 'activo' | 'expired' | 'released'>;
  expired_at: ColumnType<Date | null, string | null | undefined, string | null>;
}

// R24 P11.H — Audit log del TTL worker (60d desde assigned_at).
export interface AsigTtlLogTable {
  id: Generated<string>;
  asig_id: string;
  fired_at: ColumnType<Date, string | undefined, never>;
  expired_at: ColumnType<Date, string, string>;
  previous_state: 'activo' | 'expired' | 'released';
}

export interface BackorderItemTable {
  id: Generated<string>;
  pedido_id: string;
  pedido_linea_id: string;
  sku: string;
  qty_pendiente: number;
  qty_cumplida: ColumnType<number, number | undefined, number>;
  created_at: ColumnType<Date, string | undefined, never>;
  resolved_at: ColumnType<Date | null, string | null | undefined, string | null>;
}

export type WaitlistState = 'open' | 'expired' | 'cancelled' | 'fulfilled';

export interface WaitlistTable {
  id: Generated<string>;
  vendedor_id: string;
  cliente_id: string;
  notas: ColumnType<string | null, string | null | undefined, string | null>;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
  materialized_pedido_id: ColumnType<string | null, string | null | undefined, string | null>;
  materialized_at: ColumnType<Date | null, string | null | undefined, string | null>;
  // R24 P11.D — TTL trazabilidad.
  state: ColumnType<WaitlistState, WaitlistState | undefined, WaitlistState>;
  expired_at: ColumnType<Date | null, string | null | undefined, string | null>;
  source: ColumnType<string | null, string | null | undefined, string | null>;
  expires_at: ColumnType<Date | null, string | null | undefined, string | null>;
  source_asig_id: ColumnType<string | null, string | null | undefined, string | null>;
}

export interface WaitlistItemTable {
  id: Generated<string>;
  waitlist_id: string;
  sku: string;
  cantidad: number;
  precio_unitario: ColumnType<string, number | string, number | string>;
  created_at: ColumnType<Date, string | undefined, never>;
}

export type RepartoState = 'planificado' | 'en_ruta' | 'entregado' | 'cancelado';

export interface RepartoTable {
  id: Generated<string>;
  ruta: string;
  chofer_id: ColumnType<string | null, string | null | undefined, string | null>;
  fecha_salida: ColumnType<Date, string, string>;
  state: ColumnType<RepartoState, RepartoState | undefined, RepartoState>;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

export interface RepartoItemTable {
  id: Generated<string>;
  reparto_id: string;
  stock_asignado_id: string;
  qty_a_entregar: number;
  qty_entregada: ColumnType<number, number | undefined, number>;
  entregado_at: ColumnType<Date | null, string | null | undefined, string | null>;
}

// -------- R24 P11.E (D5) — asig invariant log --------

export type AsigInvariantRuleId =
  | 'sku_not_found'
  | 'client_not_found'
  | 'orphan_pedido'
  | 'cancelled_pedido'
  | 'invoiced_pedido'
  | 'zombie_asig'
  | 'qty_mismatch'
  | 'deposito_inconsistent';

export interface AsigInvariantLogTable {
  id: Generated<string>;
  detected_at: ColumnType<Date, string | undefined, never>;
  rule_id: string;
  asig_id: ColumnType<string | null, string | null | undefined, string | null>;
  details: ColumnType<unknown, unknown, unknown>;
  resolved_at: ColumnType<Date | null, string | null | undefined, string | null>;
  resolved_by: ColumnType<string | null, string | null | undefined, string | null>;
  resolved_note: ColumnType<string | null, string | null | undefined, string | null>;
}

/**
 * Database R14 = Database base + pedidos_r14_view + nuevas tablas.
 *
 * Importante: override de 'pedidos' / 'pedido_lineas' con el shape R14 para
 * que Kysely tipea bien las nuevas columnas. En runtime es la MISMA tabla
 * (mismo nombre físico), sólo con columnas adicionales.
 */
export interface DatabaseR14
  extends Omit<BaseDatabase, 'pedidos' | 'pedido_lineas'> {
  pedidos: PedidoR14Table;
  pedido_lineas: PedidoLineaR14Table;
  stock_asignado: StockAsignadoTable;
  asig_ttl_log: AsigTtlLogTable;
  backorder_items: BackorderItemTable;
  waitlists: WaitlistTable;
  waitlist_items: WaitlistItemTable;
  repartos: RepartoTable;
  reparto_items: RepartoItemTable;
  asig_invariant_log: AsigInvariantLogTable;
}
