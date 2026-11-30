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
