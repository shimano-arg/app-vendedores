/**
 * Fixtures sinteticos para desarrollo local y tests.
 * - NO contienen datos reales (clientes/vendedores/SKUs ficticios).
 * - Formato alineado con los schemas Zod de este paquete.
 * - Determinista (mismo output cada vez).
 *
 * Restriccion R8 Section 10: prohibido conectar a datos reales
 * hasta que haya auth y Docker/Postgres aprobados.
 */

import type { Producto } from './producto.js';
import type { Cliente } from './cliente.js';
import type { Vendedor } from './vendedor.js';
import type { User } from './user.js';
import type { Permission } from './permission.js';

export const FIXTURE_VENDEDORES: readonly Vendedor[] = [
  {
    id: 'vendedor-1',
    nombre: 'Vendedor 1 (demo)',
    email: 'vendedor1@example.test',
    zona: 'CABA',
    activo: true,
  },
  {
    id: 'vendedor-2',
    nombre: 'Vendedor 2 (demo)',
    email: 'vendedor2@example.test',
    zona: 'GBA Norte',
    activo: true,
  },
  {
    id: 'vendedor-3',
    nombre: 'Vendedor 3 (demo)',
    email: null,
    zona: null,
    activo: false,
  },
];

export const FIXTURE_CLIENTES: readonly Cliente[] = [
  {
    id: 'cliente-a',
    cardCode: 'C00001',
    razonSocial: 'Cliente A (demo)',
    cuit: '30000000001',
    provincia: 'Buenos Aires',
    localidad: 'CABA',
    vendedorId: 'vendedor-1',
  },
  {
    id: 'cliente-b',
    cardCode: 'C00002',
    razonSocial: 'Cliente B (demo)',
    cuit: '30000000002',
    provincia: 'Buenos Aires',
    localidad: 'San Isidro',
    vendedorId: 'vendedor-2',
  },
  {
    id: 'cliente-c',
    cardCode: null,
    razonSocial: 'Cliente C pre-SAP (demo)',
    cuit: null,
    provincia: 'Cordoba',
    localidad: 'Cordoba Capital',
    vendedorId: 'vendedor-1',
  },
  {
    id: 'cliente-d',
    cardCode: 'C00003',
    razonSocial: 'Cliente D sin vendedor (demo)',
    cuit: '30000000004',
    provincia: null,
    localidad: null,
    vendedorId: null,
  },
];

export const FIXTURE_PRODUCTOS: readonly Producto[] = [
  {
    sku: 'SKU-DEMO-001',
    nombre: 'Reel Demo 1000',
    marca: 'SHIMANO',
    familia: 'Pesca',
    subfamilia: 'Reeles',
    precioLista: 125000,
    moneda: 'ARS',
    activo: true,
  },
  {
    sku: 'SKU-DEMO-002',
    nombre: 'Cana Demo 7ft',
    marca: 'SHIMANO',
    familia: 'Pesca',
    subfamilia: 'Canas',
    precioLista: 85000,
    moneda: 'ARS',
    activo: true,
  },
  {
    sku: 'SKU-DEMO-003',
    nombre: 'Casette Demo 11v',
    marca: 'SHIMANO',
    familia: 'Bike',
    subfamilia: 'Transmision',
    precioLista: 210000,
    moneda: 'ARS',
    activo: true,
  },
  {
    sku: 'SKU-DEMO-004',
    nombre: 'Pedal Demo SPD',
    marca: 'SHIMANO',
    familia: 'Bike',
    subfamilia: 'Pedales',
    precioLista: 180000,
    moneda: 'ARS',
    activo: true,
  },
  {
    sku: 'SKU-DEMO-005',
    nombre: 'Linea Demo 300m',
    marca: 'PESCA',
    familia: 'Pesca',
    subfamilia: 'Lineas',
    precioLista: 32000,
    moneda: 'ARS',
    activo: true,
  },
  {
    sku: 'SKU-DEMO-OLD',
    nombre: 'Producto Demo Discontinuado',
    marca: 'OTROS',
    familia: null,
    subfamilia: null,
    precioLista: 0,
    moneda: 'ARS',
    activo: false,
  },
];

/**
 * R14 §10 Bloque A — Usuarios sinteticos. Sin datos reales.
 */
export const FIXTURE_USERS: readonly User[] = [
  {
    uid: 'uid-admin-1',
    email: 'admin1@example.test',
    displayName: 'Admin Demo 1',
    role: 'admin',
    vendorKey: null,
    active: true,
    lastLoginAt: null,
  },
  {
    uid: 'uid-reader-1',
    email: 'reader1@example.test',
    displayName: 'Reader Demo 1',
    role: 'reader',
    vendorKey: null,
    active: true,
    lastLoginAt: null,
  },
  {
    uid: 'uid-vendedor-1',
    email: 'vendedor1@example.test',
    displayName: 'Vendedor Demo 1',
    role: 'vendedor',
    vendorKey: 'vendedor-1',
    active: true,
    lastLoginAt: null,
  },
  {
    uid: 'uid-vendedor-2',
    email: 'vendedor2@example.test',
    displayName: 'Vendedor Demo 2',
    role: 'vendedor',
    vendorKey: 'vendedor-2',
    active: true,
    lastLoginAt: null,
  },
  {
    uid: 'uid-vde-1',
    email: null,
    displayName: 'VDE proxy Demo 1',
    role: 'vde',
    vendorKey: 'vendedor-1',
    active: true,
    lastLoginAt: null,
  },
  {
    uid: 'uid-retired',
    email: 'baja@example.test',
    displayName: 'Vendedor Demo Baja',
    role: 'vendedor',
    vendorKey: null, // permitido porque active=false
    active: false,
    lastLoginAt: null,
  },
];

/**
 * R14 §10 Bloque A — Permisos default (grid cerrado).
 * Debe mantenerse en sync con 004_users.sql seed.
 */
export const FIXTURE_PERMISSIONS: readonly Permission[] = (() => {
  type Row = Omit<Permission, 'id'>;
  const rows: Row[] = [
    // admin: full
    ...(['catalog', 'productos', 'clientes', 'vendedores', 'usuarios', 'pedidos'] as const).flatMap(
      (resource) =>
        (['read', 'create', 'update', 'delete'] as const).map((action) => ({
          resource,
          action,
          role: 'admin' as const,
          vendorScoped: false,
        })),
    ),
    { resource: 'permisos', action: 'read', role: 'admin', vendorScoped: false },
    { resource: 'permisos', action: 'update', role: 'admin', vendorScoped: false },

    // reader: read-only comercial
    { resource: 'catalog', action: 'read', role: 'reader', vendorScoped: false },
    { resource: 'productos', action: 'read', role: 'reader', vendorScoped: false },
    { resource: 'clientes', action: 'read', role: 'reader', vendorScoped: false },
    { resource: 'vendedores', action: 'read', role: 'reader', vendorScoped: false },
    { resource: 'pedidos', action: 'read', role: 'reader', vendorScoped: false },

    // vendedor: read comercial + write scoped
    { resource: 'catalog', action: 'read', role: 'vendedor', vendorScoped: false },
    { resource: 'productos', action: 'read', role: 'vendedor', vendorScoped: false },
    { resource: 'clientes', action: 'read', role: 'vendedor', vendorScoped: true },
    { resource: 'clientes', action: 'update', role: 'vendedor', vendorScoped: true },
    { resource: 'vendedores', action: 'read', role: 'vendedor', vendorScoped: true },
    { resource: 'pedidos', action: 'read', role: 'vendedor', vendorScoped: true },
    { resource: 'pedidos', action: 'create', role: 'vendedor', vendorScoped: true },
    { resource: 'pedidos', action: 'update', role: 'vendedor', vendorScoped: true },

    // vde: read comercial + write a clientes/pedidos del VDI
    { resource: 'catalog', action: 'read', role: 'vde', vendorScoped: false },
    { resource: 'productos', action: 'read', role: 'vde', vendorScoped: false },
    { resource: 'clientes', action: 'read', role: 'vde', vendorScoped: true },
    { resource: 'clientes', action: 'create', role: 'vde', vendorScoped: true },
    { resource: 'pedidos', action: 'read', role: 'vde', vendorScoped: true },
    { resource: 'pedidos', action: 'create', role: 'vde', vendorScoped: true },
  ];

  return rows.map((row, idx) => ({
    id: `perm-fixture-${idx + 1}`,
    ...row,
  }));
})();

