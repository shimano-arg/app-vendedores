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
import type { BuyerStats } from './buyer.js';
import type {
  ForecastRun,
  ForecastSubfamiliaOutput,
  ForecastConfigEntry,
} from './forecast.js';
import type { Target, TargetAltas } from './targets.js';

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

// ------------------------------------------------------------
// R15 §9 Bloque C (1) — Buyer fixtures
// ------------------------------------------------------------
// 3 cardCodes sinteticos cubriendo casos:
//   - BUYER-FX-001: comprador frecuente, con topSkus en varias ventanas.
//   - BUYER-FX-002: comprador moderado, sin ventanas de 3m.
//   - BUYER-FX-003: inactivo, solo ventana de 24m con 0 facturas.
// Ningun cardCode corresponde a un cliente real.
export const FIXTURE_BUYER_STATS: readonly BuyerStats[] = [
  {
    cardCode: 'BUYER-FX-001',
    cardName: 'Comprador Demo 1',
    provincia: 'Buenos Aires',
    localidad: 'CABA',
    direccion: null,
    lastRunAt: '2026-11-30T05:00:00.000Z',
    windows: [
      {
        windowMonths: 3,
        montoTotal: 150000,
        montoBruto: 150000,
        notasCreditoArs: 0,
        notasCreditoCount: 0,
        facturasCount: 2,
        montoPromedio: 75000,
        primeraCompra: '2026-09-15',
        ultimaCompra: '2026-11-05',
        frecuenciaDias: 51,
        facturasPorMes: 0.67,
        diasDesdeUltima: 25,
        topSkus: [
          {
            sku: 'SKU-DEMO-001',
            nombre: 'Reel Demo 1000',
            qty: 2,
            monto: 100000,
            pctMonto: 66.67,
            categoria: 'REELS',
          },
          {
            sku: 'SKU-DEMO-002',
            nombre: 'Cana Demo 7ft',
            qty: 1,
            monto: 50000,
            pctMonto: 33.33,
            categoria: 'CAÑAS',
          },
        ],
        topCategorias: [
          { categoria: 'REELS', monto: 100000, pctMonto: 66.67 },
          { categoria: 'CAÑAS', monto: 50000, pctMonto: 33.33 },
        ],
      },
      {
        windowMonths: 12,
        montoTotal: 500000,
        montoBruto: 520000,
        notasCreditoArs: -20000,
        notasCreditoCount: 1,
        facturasCount: 7,
        montoPromedio: 71428.57,
        primeraCompra: '2026-01-10',
        ultimaCompra: '2026-11-05',
        frecuenciaDias: 50.2,
        facturasPorMes: 0.58,
        diasDesdeUltima: 25,
        topSkus: [
          {
            sku: 'SKU-DEMO-001',
            nombre: 'Reel Demo 1000',
            qty: 6,
            monto: 350000,
            pctMonto: 70,
            categoria: 'REELS',
          },
          {
            sku: 'SKU-DEMO-005',
            nombre: 'Linea Demo 300m',
            qty: 4,
            monto: 150000,
            pctMonto: 30,
            categoria: 'LÍNEAS',
          },
        ],
        topCategorias: [
          { categoria: 'REELS', monto: 350000, pctMonto: 70 },
          { categoria: 'LÍNEAS', monto: 150000, pctMonto: 30 },
        ],
      },
    ],
  },
  {
    cardCode: 'BUYER-FX-002',
    cardName: 'Comprador Demo 2',
    provincia: 'Cordoba',
    localidad: 'Cordoba Capital',
    direccion: null,
    lastRunAt: '2026-11-30T05:00:00.000Z',
    windows: [
      {
        windowMonths: 6,
        montoTotal: 85000,
        montoBruto: 85000,
        notasCreditoArs: 0,
        notasCreditoCount: 0,
        facturasCount: 1,
        montoPromedio: 85000,
        primeraCompra: '2026-07-01',
        ultimaCompra: '2026-07-01',
        frecuenciaDias: null,
        facturasPorMes: 0.17,
        diasDesdeUltima: 152,
        topSkus: [
          {
            sku: 'SKU-DEMO-002',
            nombre: 'Cana Demo 7ft',
            qty: 1,
            monto: 85000,
            pctMonto: 100,
            categoria: 'CAÑAS',
          },
        ],
        topCategorias: [{ categoria: 'CAÑAS', monto: 85000, pctMonto: 100 }],
      },
    ],
  },
  {
    cardCode: 'BUYER-FX-003',
    cardName: 'Comprador Demo 3 (inactivo)',
    provincia: null,
    localidad: null,
    direccion: null,
    lastRunAt: '2026-11-30T05:00:00.000Z',
    windows: [
      {
        windowMonths: 24,
        montoTotal: 0,
        montoBruto: 0,
        notasCreditoArs: 0,
        notasCreditoCount: 0,
        facturasCount: 0,
        montoPromedio: 0,
        primeraCompra: null,
        ultimaCompra: null,
        frecuenciaDias: null,
        facturasPorMes: 0,
        diasDesdeUltima: null,
        topSkus: [],
        topCategorias: [],
      },
    ],
  },
];

// ------------------------------------------------------------
// R15 §9 Bloque C (2) — Forecast fixtures
// ------------------------------------------------------------
export const FIXTURE_FORECAST_RUN: ForecastRun = {
  versionId: 'fx-v1-2026-11',
  approach: 'fx - demo synthetic',
  generatedAt: '2026-11-30T05:00:00.000Z',
  isCurrent: true,
  wapeMedian: 0.42,
  nSubfamilias: 3,
  nWapeLt03: 1,
  nWapeLt05: 2,
};

export const FIXTURE_FORECAST_SUBFAMILIAS: readonly ForecastSubfamiliaOutput[] = [
  {
    subfamiliaSlug: 'fx-reels-casting',
    subfamilia: 'FX Reels Casting (demo)',
    approach: 'fx - demo',
    metrics: { wape: 0.28, bias: -0.05, mae: 12.3, nObs: 36 },
    config: { horizon: 6, backtestH: 3, backtestWindows: 3 },
    forecast: [
      { ds: '2026-12-01', h: 1, yHat: 50, piLo: 40, piHi: 60, model: 'ETS', alpha: 0.5 },
      { ds: '2027-01-01', h: 2, yHat: 55, piLo: 42, piHi: 68, model: 'ETS', alpha: 0.5 },
      { ds: '2027-02-01', h: 3, yHat: 48, piLo: 36, piHi: 60, model: 'ETS', alpha: 0.5 },
      { ds: '2027-03-01', h: 4, yHat: 60, piLo: 45, piHi: 75, model: 'ETS', alpha: 0.5 },
      { ds: '2027-04-01', h: 5, yHat: 58, piLo: 44, piHi: 72, model: 'ETS', alpha: 0.5 },
      { ds: '2027-05-01', h: 6, yHat: 62, piLo: 48, piHi: 76, model: 'ETS', alpha: 0.5 },
    ],
  },
  {
    subfamiliaSlug: 'fx-canas-spinning',
    subfamilia: 'FX Canas Spinning (demo)',
    approach: 'fx - demo',
    metrics: { wape: 0.45, bias: 0.02, mae: 8.1, nObs: 36 },
    config: { horizon: 3, backtestH: 3, backtestWindows: 2 },
    forecast: [
      { ds: '2026-12-01', h: 1, yHat: 30, piLo: null, piHi: null, model: 'Theta', alpha: null },
      { ds: '2027-01-01', h: 2, yHat: 32, piLo: null, piHi: null, model: 'Theta', alpha: null },
      { ds: '2027-02-01', h: 3, yHat: 28, piLo: null, piHi: null, model: 'Theta', alpha: null },
    ],
  },
  {
    subfamiliaSlug: 'fx-lineas-mono',
    subfamilia: 'FX Lineas Monofilamento (demo)',
    approach: 'fx - demo',
    metrics: { wape: 0.72, bias: 0.11, mae: 20.4, nObs: 24 },
    config: { horizon: 6, backtestH: 3, backtestWindows: 2 },
    forecast: [
      { ds: '2026-12-01', h: 1, yHat: 15, piLo: 8, piHi: 22, model: 'ARIMA', alpha: 0.7 },
      { ds: '2027-01-01', h: 2, yHat: 18, piLo: 9, piHi: 26, model: 'ARIMA', alpha: 0.7 },
      { ds: '2027-02-01', h: 3, yHat: 20, piLo: 10, piHi: 30, model: 'ARIMA', alpha: 0.7 },
      { ds: '2027-03-01', h: 4, yHat: 22, piLo: 11, piHi: 33, model: 'ARIMA', alpha: 0.7 },
      { ds: '2027-04-01', h: 5, yHat: 25, piLo: 12, piHi: 38, model: 'ARIMA', alpha: 0.7 },
      { ds: '2027-05-01', h: 6, yHat: 28, piLo: 13, piHi: 42, model: 'ARIMA', alpha: 0.7 },
    ],
  },
];

export const FIXTURE_FORECAST_CONFIG: readonly ForecastConfigEntry[] = [
  {
    bucket: 'multipliers',
    key: 'fx-reels-casting',
    valueNumeric: 1.1,
    valueBoolean: null,
    valueText: null,
    updatedBy: 'fixture',
  },
  {
    bucket: 'multipliers',
    key: 'fx-canas-spinning',
    valueNumeric: 0.95,
    valueBoolean: null,
    valueText: null,
    updatedBy: 'fixture',
  },
  {
    bucket: 'discontinued_skus',
    key: 'SKU-DEMO-OLD',
    valueNumeric: null,
    valueBoolean: true,
    valueText: null,
    updatedBy: 'fixture',
  },
];

// ------------------------------------------------------------
// R15 §9 Bloque C (3) — Targets fixtures
// ------------------------------------------------------------
export const FIXTURE_TARGETS: readonly Target[] = [
  {
    vendedorId: 'vendedor-1',
    year: 2026,
    month: 10, // noviembre (0-indexed)
    targetArs: 3000000,
    targetByFamily: {
      REEL: 1500000,
      CANAS: 1000000,
      LINEAS: 500000,
    },
    targetVisitas: 30,
    updatedBy: 'fixture-user',
    updatedByEmail: 'fixture@example.test',
    legacyDocId: 'VENDEDOR_1_2026_10',
  },
  {
    vendedorId: 'vendedor-1',
    year: 2026,
    month: 11, // diciembre
    targetArs: 2500000,
    targetByFamily: {
      REEL: 1000000,
      CANAS: 1000000,
      LINEAS: 500000,
    },
    targetVisitas: 25,
    updatedBy: 'fixture-user',
    updatedByEmail: 'fixture@example.test',
    legacyDocId: 'VENDEDOR_1_2026_11',
  },
  {
    vendedorId: 'vendedor-2',
    year: 2026,
    month: 11,
    targetArs: 1800000,
    targetByFamily: {
      REEL: null,
      CANAS: 1200000,
      LINEAS: 600000,
    },
    targetVisitas: null,
    updatedBy: null,
    updatedByEmail: null,
    legacyDocId: 'VENDEDOR_2_2026_11',
  },
];

export const FIXTURE_TARGET_ALTAS: readonly TargetAltas[] = [
  {
    vendedorId: 'vendedor-1',
    year: 2026,
    month: 10,
    altaIds: ['cliente-a', 'cliente-c'],
    updatedBy: 'fixture-user',
  },
  {
    vendedorId: 'vendedor-2',
    year: 2026,
    month: 11,
    altaIds: ['cliente-b'],
    updatedBy: null,
  },
];
