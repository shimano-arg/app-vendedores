import type { ColumnType, Generated } from 'kysely';

/**
 * Tipos Kysely para el schema Postgres objetivo.
 * Equivalentes conceptuales a las colecciones Firestore actuales,
 * normalizados (no embebidos).
 *
 * Convencion: snake_case en columnas, camelCase en codigo via mapper.
 */

export interface VendedorTable {
  id: string;
  nombre: string;
  email: string | null;
  zona: string | null;
  activo: boolean;
  // R17 §4 PR-026 — sync fields.
  source_system: 'sap' | 'firestore' | 'app' | 'manual' | 'bq';
  source_updated_at: ColumnType<Date, string | undefined, string> | null;
  synced_at: ColumnType<Date, string | undefined, string> | null;
  sync_status: 'unknown' | 'pending' | 'ok' | 'stale' | 'error' | 'disabled';
  checksum: string | null;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

export interface ClienteTable {
  id: string;
  card_code: string | null;
  razon_social: string;
  cuit: string | null;
  provincia: string | null;
  localidad: string | null;
  vendedor_id: string | null;
  // R17 §4 — geografía normalizada (migration 021). Preserva TEXT libres.
  provincia_codigo: string | null;
  localidad_id: number | null;
  // R17 §4 PR-026 — sync fields (migration 026). sync_status default 'unknown'.
  source_system: 'sap' | 'firestore' | 'app' | 'manual' | 'bq';
  source_updated_at: ColumnType<Date, string | undefined, string> | null;
  synced_at: ColumnType<Date, string | undefined, string> | null;
  sync_status: 'unknown' | 'pending' | 'ok' | 'stale' | 'error' | 'disabled';
  checksum: string | null;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

export interface PedidoTable {
  id: Generated<string>;
  vendedor_id: string;
  cliente_id: string;
  state: 'draft' | 'pending' | 'confirmed' | 'backorder' | 'invoiced' | 'cancelled';
  doc_num: number | null;
  notas: string | null;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

export interface PedidoLineaTable {
  id: Generated<string>;
  pedido_id: string;
  sku: string;
  cantidad: number;
  precio_unitario: ColumnType<string, number | string, number | string>; // numeric(14,2)
  origen: 'app' | 'sap' | 'asig' | null;
  // R17 §4 — depósito normalizado FK (migration 023).
  deposito_codigo: string | null;
  // R17 §4 PR-028 — updated_at + trigger set_updated_at.
  updated_at: ColumnType<Date, string | undefined, string>;
  created_at: ColumnType<Date, string | undefined, never>;
}

export interface StockSnapshotTable {
  sku: string;
  deposito: string;
  libre: number;
  reservado: number;
  libre_transito: number;
  as_of: ColumnType<Date, string, string>;
}

export interface ProductoTable {
  sku: string;
  nombre: string;
  marca: 'SHIMANO' | 'PESCA' | 'BIKE' | 'OTROS' | null;
  familia: string | null;
  subfamilia: string | null;
  // R17 §4 — jerarquía catálogo (migration 022). Preserva TEXT libres.
  familia_codigo: string | null;
  subfamilia_slug: string | null;
  precio_lista: ColumnType<string, number | string, number | string>; // numeric(14,2)
  moneda: 'ARS' | 'USD';
  activo: boolean;
  // R17 §4 PR-026 — sync fields.
  source_system: 'sap' | 'firestore' | 'app' | 'manual' | 'bq';
  source_updated_at: ColumnType<Date, string | undefined, string> | null;
  synced_at: ColumnType<Date, string | undefined, string> | null;
  sync_status: 'unknown' | 'pending' | 'ok' | 'stale' | 'error' | 'disabled';
  checksum: string | null;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

// ------------------------------------------------------------
// R15 §9 Bloque C (1) — Buyer
// ------------------------------------------------------------
export interface ClientBuyerStatsTable {
  card_code: string;
  card_name: string | null;
  provincia: string | null;
  localidad: string | null;
  direccion: string | null;
  last_run_at: ColumnType<Date | null, string | null | undefined, string | null>;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

export interface ClientBuyerStatsWindowTable {
  card_code: string;
  window_months: 3 | 6 | 12 | 24;
  monto_total: ColumnType<string, number | string, number | string>;
  monto_bruto: ColumnType<string, number | string, number | string>;
  notas_credito_ars: ColumnType<string, number | string, number | string>;
  notas_credito_count: number;
  facturas_count: number;
  monto_promedio: ColumnType<string, number | string, number | string>;
  primera_compra: ColumnType<Date | null, string | null | undefined, string | null>;
  ultima_compra: ColumnType<Date | null, string | null | undefined, string | null>;
  frecuencia_dias: ColumnType<string | null, number | string | null | undefined, number | string | null>;
  facturas_por_mes: ColumnType<string, number | string, number | string>;
  dias_desde_ultima: number | null;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

export interface ClientBuyerStatsTopSkuTable {
  card_code: string;
  window_months: 3 | 6 | 12 | 24;
  rank_pos: number;
  sku: string;
  nombre: string;
  qty: ColumnType<string, number | string, number | string>;
  monto: ColumnType<string, number | string, number | string>;
  pct_monto: ColumnType<string, number | string, number | string>;
  categoria: string;
  created_at: ColumnType<Date, string | undefined, never>;
}

export interface ClientBuyerStatsTopCategoriaTable {
  card_code: string;
  window_months: 3 | 6 | 12 | 24;
  rank_pos: number;
  categoria: string;
  monto: ColumnType<string, number | string, number | string>;
  pct_monto: ColumnType<string, number | string, number | string>;
  created_at: ColumnType<Date, string | undefined, never>;
}

// ------------------------------------------------------------
// R15 §9 Bloque C (2) — Forecast
// ------------------------------------------------------------
export interface ForecastRunTable {
  version_id: string;
  approach: string;
  generated_at: ColumnType<Date, string, string>;
  is_current: boolean;
  wape_median: ColumnType<string | null, number | string | null | undefined, number | string | null>;
  n_subfamilias: number;
  n_wape_lt_03: number;
  n_wape_lt_05: number;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

export interface ForecastSubfamiliaOutputTable {
  version_id: string;
  subfamilia_slug: string;
  subfamilia: string;
  wape: ColumnType<string | null, number | string | null | undefined, number | string | null>;
  bias: ColumnType<string | null, number | string | null | undefined, number | string | null>;
  mae: ColumnType<string | null, number | string | null | undefined, number | string | null>;
  n_obs: number;
  horizon: number;
  backtest_h: number | null;
  backtest_windows: number | null;
  approach: string;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

export interface ForecastPointTable {
  version_id: string;
  subfamilia_slug: string;
  ds: ColumnType<Date, string, string>;
  h: number;
  y_hat: number;
  pi_lo: number | null;
  pi_hi: number | null;
  model: string;
  alpha: ColumnType<string | null, number | string | null | undefined, number | string | null>;
  created_at: ColumnType<Date, string | undefined, never>;
}

export interface ForecastConfigTable {
  bucket: 'multipliers' | 'discontinued_skus';
  key: string;
  value_numeric: ColumnType<string | null, number | string | null | undefined, number | string | null>;
  value_boolean: boolean | null;
  value_text: string | null;
  updated_by: string | null;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

// ------------------------------------------------------------
// R15 §9 Bloque C (3) — Targets
// ------------------------------------------------------------
export interface TargetsTable {
  vendedor_id: string;
  year: number;
  month: number;
  target_ars: ColumnType<string, number | string, number | string>;
  target_reel: ColumnType<string | null, number | string | null | undefined, number | string | null>;
  target_canas: ColumnType<string | null, number | string | null | undefined, number | string | null>;
  target_lineas: ColumnType<string | null, number | string | null | undefined, number | string | null>;
  target_visitas: number | null;
  updated_by: string | null;
  updated_by_email: string | null;
  legacy_doc_id: string | null;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

export interface TargetAltasTable {
  vendedor_id: string;
  year: number;
  month: number;
  alta_ids: string[];
  updated_by: string | null;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

/**
 * R14 §10 Bloque A — Usuarios.
 * Equivalente conceptual a Firestore /roles/{uid}. Roles normalizados
 * al whitelist del middleware JWT (apps/api/src/auth/jwt.ts).
 */
export interface UserTable {
  uid: string;
  email: string | null;
  display_name: string | null;
  role: 'admin' | 'vendedor' | 'reader' | 'vde';
  vendor_key: string | null;
  active: boolean;
  last_login_at: ColumnType<Date, string | undefined, string | undefined> | null;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

/**
 * R14 §10 Bloque A — Permisos.
 * Catalogo cerrado (resource, action, role) con flag vendor_scoped.
 */
export interface PermissionTable {
  id: Generated<string>;
  resource:
    | 'catalog'
    | 'productos'
    | 'clientes'
    | 'vendedores'
    | 'usuarios'
    | 'permisos'
    | 'pedidos';
  action: 'read' | 'create' | 'update' | 'delete';
  role: 'admin' | 'vendedor' | 'reader' | 'vde';
  vendor_scoped: boolean;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

/**
 * R15 §9 Bloque C — Modulo 6 Seguimiento comercial.
 */
export interface VisitTable {
  id: Generated<string>;
  cliente_id: string;
  vendedor_id: string;
  interaction_type: 'visita' | 'contacto';
  forma_contacto: string | null;
  owner_uid: string;
  created_by_uid: string;
  on_behalf_of: boolean;
  // DATE column. Comparamos como string YYYY-MM-DD (safe para ISO).
  fecha: ColumnType<Date | string, string, string>;
  tienda: string;
  provincia: string | null;
  localidad: string | null;
  // R17 §4 — geografía normalizada (migration 021). Preserva TEXT libres.
  provincia_codigo: string | null;
  localidad_id: number | null;
  comentario: string | null;
  gps_status: 'ok' | 'denied' | 'skipped-quick' | 'error' | 'unavailable' | null;
  gps_lat: number | null;
  gps_lon: number | null;
  gps_accuracy_m: number | null;
  gps_captured_at: ColumnType<Date, string | undefined, string> | null;
  gps_distance_m: number | null;
  gps_ref_lat: number | null;
  gps_ref_lon: number | null;
  gps_ref_source: string | null;
  gps_error: string | null;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

export interface VisitPhotoTable {
  id: Generated<string>;
  visit_id: string;
  storage_path: string;
  bucket: string;
  mime_type: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/heic';
  size_bytes: number;
  captured_at: ColumnType<Date, string | undefined, string> | null;
  sha256: string | null;
  created_at: ColumnType<Date, string | undefined, never>;
}

export interface TaskTable {
  id: Generated<string>;
  vendedor_id: string;
  cliente_id: string | null;
  visit_id: string | null;
  title: string;
  notes: string | null;
  state: 'pending' | 'in_progress' | 'done' | 'cancelled';
  priority: 'low' | 'normal' | 'high';
  due_date: ColumnType<Date | string, string, string> | null;
  completed_at: ColumnType<Date, string | undefined, string> | null;
  created_by_uid: string;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

/**
 * R15 §9 Bloque C — Modulo 7 Notificaciones.
 */
export interface NotificationTable {
  id: Generated<string>;
  idempotency_key: string;
  type:
    | 'waitlist_new'
    | 'waitlist_resolved'
    | 'pedido_confirmed'
    | 'pedido_pending_aged'
    | 'pedido_cancelled'
    | 'rendicion_approved'
    | 'rendicion_rejected'
    | 'alta_cliente_approved'
    | 'alta_cliente_rejected'
    | 'stock_asig_released'
    | 'task_assigned'
    | 'task_due_soon'
    | 'generic';
  channel: 'email' | 'in_app' | 'push';
  target_uid: string;
  target_email: string | null;
  from_uid: string;
  from_email: string | null;
  title: string;
  body: string | null;
  payload: unknown | null; // jsonb
  state: 'queued' | 'sent' | 'failed' | 'skipped';
  sent_at: ColumnType<Date, string | undefined, string> | null;
  read_at: ColumnType<Date, string | undefined, string> | null;
  attempts: number;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

// ------------------------------------------------------------
// R17 Frente A — Geografía / Catálogo / Depósitos (migrations 021-023)
// ------------------------------------------------------------
export interface ProvinciaTable {
  codigo: string;
  nombre: string;
  iso_3166_2: string | null;
  pais_iso: string;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

export interface LocalidadTable {
  id: Generated<number>;
  provincia_codigo: string;
  nombre: string;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

export interface FamiliaTable {
  codigo: string;
  nombre: string;
  marca: 'SHIMANO' | 'PESCA' | 'BIKE' | 'OTROS';
  descripcion: string | null;
  activo: boolean;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

export interface SubfamiliaTable {
  slug: string;
  nombre: string;
  familia_codigo: string;
  activo: boolean;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

export interface DepositoTable {
  codigo: string;
  nombre: string;
  tipo: 'fisico' | 'transito' | 'virtual';
  provincia_codigo: string | null;
  activo: boolean;
  descripcion: string | null;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

// ------------------------------------------------------------
// R17 Frente A PR-024 — Referencia facturas/NC (minimal; SSOT en SAP+BQ)
// ------------------------------------------------------------
export interface FacturaReferenciaTable {
  doc_type: 'FA' | 'FB' | 'FC' | 'NC' | 'ND' | 'OTRO';
  doc_num: number;
  series: string;
  pedido_id: string | null;
  emitted_at: ColumnType<Date, string, string>;
  source: 'sap' | 'manual' | 'sync';
  references_doc_type: 'FA' | 'FB' | 'FC' | 'NC' | 'ND' | 'OTRO' | null;
  references_doc_num: number | null;
  references_series: string | null;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

// ------------------------------------------------------------
// R17 Frente A PR-025 — target_altas normalizado (target_altas_items)
// ------------------------------------------------------------
export interface TargetAltasItemTable {
  vendedor_id: string;
  year: number;
  month: number;
  cliente_id: string;
  added_at: ColumnType<Date, string | undefined, string>;
  added_by: string | null;
  created_at: ColumnType<Date, string | undefined, never>;
}

// ------------------------------------------------------------
// R17 Frente A PR-026 — sync_runs
// ------------------------------------------------------------
export interface SyncRunTable {
  id: Generated<number>;
  source_system: 'sap' | 'firestore' | 'app' | 'manual' | 'bq';
  target_table: string;
  started_at: ColumnType<Date, string | undefined, string>;
  finished_at: ColumnType<Date, string | undefined, string> | null;
  rows_inserted: number;
  rows_updated: number;
  rows_skipped: number;
  rows_errored: number;
  checksum_match: boolean | null;
  status: 'running' | 'ok' | 'partial' | 'failed' | 'aborted';
  delta_mode: boolean;
  error_message: string | null;
  created_at: ColumnType<Date, string | undefined, never>;
}

// ------------------------------------------------------------
// R18 Frente C — SAP Outbox (migration 032).
// ------------------------------------------------------------
export type SapOutboxState =
  | 'pending'
  | 'sent'
  | 'acknowledged'
  | 'failed'
  | 'ambiguous';
export type SapOutboxAggregate =
  | 'pedido'
  | 'nota_credito'
  | 'alta_cliente'
  | 'reparto';
export type SapOutboxEventType =
  | 'pedido_confirmed'
  | 'pedido_cancelled'
  | 'nota_credito_created'
  | 'alta_cliente_approved'
  | 'reparto_dispatched';

export interface SapOutboxTable {
  id: Generated<string>;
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
  next_retry_at: ColumnType<Date, string | undefined, string> | null;
  processed_at: ColumnType<Date, string | undefined, string> | null;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
  // R24 P1.B — claim_token fencing (migration 039). NULL cuando el row
  // esta libre; UUID cuando algun worker lo reclamo.
  claim_token: string | null;
  claim_expires_at: ColumnType<Date, string | null | undefined, string | null> | null;
  claim_worker_id: string | null;
}

// ------------------------------------------------------------
// R18 Frente C — ref_healing_quarantine.
// Nota: migracion 030 ya creo `migration_quarantine` con shape distinto
// (run_id, entity, source_doc_id, raw_json) para flows F8. R18 usa una
// tabla separada `ref_healing_quarantine` para no colisionar.
// ------------------------------------------------------------
export type QuarantineReason =
  | 'ref_healing_ambiguous'
  | 'ref_healing_missing_sku'
  | 'ref_healing_renamed_sku'
  | 'ref_healing_orphan_pedido'
  | 'other';

export interface RefHealingQuarantineTable {
  id: Generated<string>;
  source_table: string;
  source_row_id: string;
  reason_code: QuarantineReason;
  details: unknown;
  resolved_at: ColumnType<Date, string | undefined, string> | null;
  resolved_by: string | null;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}

/**
 * Database interface agregada. Pasar a Kysely<Database>.
 */
export interface Database {
  vendedores: VendedorTable;
  clientes: ClienteTable;
  pedidos: PedidoTable;
  pedido_lineas: PedidoLineaTable;
  stock_snapshots: StockSnapshotTable;
  productos: ProductoTable;
  // R14 §10 Bloque A — Usuarios + Permisos.
  users: UserTable;
  permissions: PermissionTable;
  client_buyer_stats: ClientBuyerStatsTable;
  client_buyer_stats_window: ClientBuyerStatsWindowTable;
  client_buyer_stats_top_sku: ClientBuyerStatsTopSkuTable;
  client_buyer_stats_top_categoria: ClientBuyerStatsTopCategoriaTable;
  forecast_run: ForecastRunTable;
  forecast_subfamilia_output: ForecastSubfamiliaOutputTable;
  forecast_point: ForecastPointTable;
  forecast_config: ForecastConfigTable;
  targets: TargetsTable;
  target_altas: TargetAltasTable;
  // R15 Bloque C — Modulo 6 Seguimiento comercial.
  visits: VisitTable;
  visit_photos: VisitPhotoTable;
  tasks: TaskTable;
  // R15 Bloque C — Modulo 7 Notificaciones.
  notifications: NotificationTable;
  // R17 Frente A — Geografía / Catálogo / Depósitos / Sync.
  provincias: ProvinciaTable;
  localidades: LocalidadTable;
  familias: FamiliaTable;
  subfamilias: SubfamiliaTable;
  depositos: DepositoTable;
  factura_referencias: FacturaReferenciaTable;
  target_altas_items: TargetAltasItemTable;
  sync_runs: SyncRunTable;
  // R18 Frente C — SAP Outbox + Ref-healing Quarantine.
  sap_outbox: SapOutboxTable;
  ref_healing_quarantine: RefHealingQuarantineTable;
  // R19 Frente B — Planner positions (drag-drop persistido).
  planner_positions: PlannerPositionTable;
}

// ------------------------------------------------------------
// R19 Frente B — Planner positions (migration 035).
// ------------------------------------------------------------
export type PlannerColumnOverride =
  | 'oferta'
  | 'pending'
  | 'confirmado'
  | 'asig'
  | 'facturar'
  | 'entregado';

export interface PlannerPositionTable {
  id: Generated<string>;
  user_uid: string;
  pedido_id: string;
  column_override: PlannerColumnOverride | null;
  position_index: number;
  updated_by_uid: string;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
}
