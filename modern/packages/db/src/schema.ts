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
  precio_lista: ColumnType<string, number | string, number | string>; // numeric(14,2)
  moneda: 'ARS' | 'USD';
  activo: boolean;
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
 * Database interface agregada. Pasar a Kysely<Database>.
 */
export interface Database {
  vendedores: VendedorTable;
  clientes: ClienteTable;
  pedidos: PedidoTable;
  pedido_lineas: PedidoLineaTable;
  stock_snapshots: StockSnapshotTable;
  productos: ProductoTable;
  users: UserTable;
  permissions: PermissionTable;
}
