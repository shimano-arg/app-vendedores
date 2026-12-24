/**
 * Zod schemas para validar records provenientes de Firestore (o fixtures)
 * antes de insertar en PG. Alineado con F8_MIGRACION_DATOS_DISENO.md §3
 * y R17 §10 (ampliado para Bloque C: buyer, forecast, targets, visits,
 * tasks, notifications).
 */

import { z } from 'zod';

// ============================================================
// Shared helpers
// ============================================================

const dateOrString = z.string().datetime().or(z.date()).nullable().optional();
const dateRequired = z.string().datetime().or(z.date());

// ============================================================
// Bloque A (ya existia; preservado)
// ============================================================

export const productoFsSchema = z.object({
  sku: z.string().regex(/^[A-Za-z0-9-]{3,32}$/),
  nombre: z.string().min(1).max(256),
  marca: z.enum(['SHIMANO', 'PESCA', 'BIKE', 'OTROS']).nullable().optional(),
  familia: z.string().nullable().optional(),
  subfamilia: z.string().nullable().optional(),
  precio_lista: z.number().nonnegative(),
  moneda: z.enum(['ARS', 'USD']).default('ARS'),
  activo: z.boolean().default(true),
  createdAt: dateOrString,
  updatedAt: dateOrString,
});
export type ProductoFs = z.infer<typeof productoFsSchema>;

export const clienteFsSchema = z.object({
  id: z.string().min(1),
  cardCode: z.string().nullable().optional(),
  razonSocial: z.string().min(1),
  cuit: z.string().regex(/^[0-9-]{11,13}$/).nullable().optional(),
  provincia: z.string().nullable().optional(),
  localidad: z.string().nullable().optional(),
  vendedorId: z.string().nullable().optional(),
  createdAt: dateOrString,
  updatedAt: dateOrString,
});
export type ClienteFs = z.infer<typeof clienteFsSchema>;

export const vendedorFsSchema = z.object({
  id: z.string().min(1),
  nombre: z.string().min(1).max(128),
  email: z.string().email().nullable().optional(),
  zona: z.string().nullable().optional(),
  activo: z.boolean().default(true),
  updatedAt: dateOrString,
});
export type VendedorFs = z.infer<typeof vendedorFsSchema>;

export const pedidoLineaFsSchema = z.object({
  sku: z.string(),
  qty: z.number().int().positive(),
  precioUnit: z.number().nonnegative(),
  origen: z.enum(['app', 'sap', 'asig']).nullable().optional(),
});

export const pedidoFsSchema = z.object({
  id: z.string().min(1),
  vendorKey: z.string().min(1),
  cardCode: z.string().min(1),
  state: z.enum(['draft', 'pending', 'confirmed', 'backorder', 'invoiced', 'cancelled']),
  docNum: z.number().int().nullable().optional(),
  notas: z.string().nullable().optional(),
  lines: z.array(pedidoLineaFsSchema).default([]),
  createdAt: dateOrString,
  updatedAt: dateOrString,
});
export type PedidoFs = z.infer<typeof pedidoFsSchema>;

export const stockSnapshotFsSchema = z.object({
  sku: z.string(),
  deposito: z.string(),
  libre: z.number().int().nonnegative(),
  reservado: z.number().int().nonnegative(),
  libreTransito: z.number().int().nonnegative().default(0),
  asOf: dateRequired,
});
export type StockSnapshotFs = z.infer<typeof stockSnapshotFsSchema>;

// ============================================================
// Bloque C (R17 §10)
// ============================================================

// ---------- Buyer stats ----------
// Firestore legacy shape: client_buyer_stats/{cardCode} documento con
// stats_3m, stats_6m, stats_12m, stats_24m como mapas embedded + top_sku
// y top_categoria arrays. Replicamos ese shape; el transformer fan-out
// a 4 tablas PG.

export const buyerWindowStatsFsSchema = z.object({
  montoTotal: z.number().nonnegative().default(0),
  montoBruto: z.number().nonnegative().default(0),
  notasCreditoArs: z.number().nonpositive().default(0),
  notasCreditoCount: z.number().int().nonnegative().default(0),
  facturasCount: z.number().int().nonnegative().default(0),
  montoPromedio: z.number().nonnegative().default(0),
  primeraCompra: z.string().nullable().optional(),
  ultimaCompra: z.string().nullable().optional(),
  frecuenciaDias: z.number().nullable().optional(),
  facturasPorMes: z.number().nonnegative().default(0),
  diasDesdeUltima: z.number().int().nullable().optional(),
  topSku: z
    .array(
      z.object({
        sku: z.string().min(1),
        nombre: z.string().min(1),
        qty: z.number().nonnegative(),
        monto: z.number().nonnegative(),
        pctMonto: z.number().min(0).max(100),
        categoria: z.string().default('OTRO'),
      }),
    )
    .default([]),
  topCategoria: z
    .array(
      z.object({
        categoria: z.string().min(1),
        monto: z.number().nonnegative(),
        pctMonto: z.number().min(0).max(100),
      }),
    )
    .default([]),
});
export type BuyerWindowStatsFs = z.infer<typeof buyerWindowStatsFsSchema>;

export const buyerStatsFsSchema = z.object({
  cardCode: z.string().min(1).max(64),
  cardName: z.string().nullable().optional(),
  provincia: z.string().nullable().optional(),
  localidad: z.string().nullable().optional(),
  direccion: z.string().nullable().optional(),
  lastRunAt: dateOrString,
  stats_3m: buyerWindowStatsFsSchema.optional(),
  stats_6m: buyerWindowStatsFsSchema.optional(),
  stats_12m: buyerWindowStatsFsSchema.optional(),
  stats_24m: buyerWindowStatsFsSchema.optional(),
  updatedAt: dateOrString,
});
export type BuyerStatsFs = z.infer<typeof buyerStatsFsSchema>;

// ---------- Forecast ----------
// Firestore legacy: forecast_output/{slug} + forecast_output_meta/current
// + forecast_config/{bucket}. Tratamos el input como un paquete flat con
// un "run" header y un array de subfamilias, cada una con su array de
// points.

export const forecastPointFsSchema = z.object({
  ds: z.string(), // ISO date YYYY-MM-DD
  h: z.number().int().min(1).max(24),
  yHat: z.number().int().nonnegative(),
  piLo: z.number().int().nonnegative().nullable().optional(),
  piHi: z.number().int().nonnegative().nullable().optional(),
  model: z.string().min(1),
  alpha: z.number().min(0).max(1).nullable().optional(),
});

export const forecastSubfamiliaFsSchema = z.object({
  subfamiliaSlug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,127}$/),
  subfamilia: z.string().min(1),
  wape: z.number().nonnegative().nullable().optional(),
  bias: z.number().nullable().optional(),
  mae: z.number().nullable().optional(),
  nObs: z.number().int().nonnegative().default(0),
  horizon: z.number().int().min(1).max(24),
  backtestH: z.number().int().min(1).max(24).nullable().optional(),
  backtestWindows: z.number().int().min(1).max(24).nullable().optional(),
  approach: z.string().min(1),
  forecast: z.array(forecastPointFsSchema).default([]),
});

export const forecastRunFsSchema = z.object({
  versionId: z.string().min(1).max(128),
  approach: z.string().min(1).max(128),
  generatedAt: dateRequired,
  isCurrent: z.boolean().default(false),
  wapeMedian: z.number().nullable().optional(),
  nSubfamilias: z.number().int().nonnegative().default(0),
  nWapeLt03: z.number().int().nonnegative().default(0),
  nWapeLt05: z.number().int().nonnegative().default(0),
  subfamilias: z.array(forecastSubfamiliaFsSchema).default([]),
  updatedAt: dateOrString,
});
export type ForecastRunFs = z.infer<typeof forecastRunFsSchema>;

export const forecastConfigFsSchema = z.object({
  bucket: z.enum(['multipliers', 'discontinued_skus']),
  key: z.string().min(1).max(128),
  valueNumeric: z.number().nullable().optional(),
  valueBoolean: z.boolean().nullable().optional(),
  valueText: z.string().nullable().optional(),
  updatedBy: z.string().nullable().optional(),
  updatedAt: dateOrString,
});
export type ForecastConfigFs = z.infer<typeof forecastConfigFsSchema>;

// ---------- Targets ----------
// Legacy docId: `${normKey(vendorKey)}_${year}_${month0}`. Mantenemos
// legacyDocId para cruzar.

export const targetFsSchema = z.object({
  legacyDocId: z.string().min(1),
  vendorKey: z.string().min(1),
  year: z.number().int().min(2020).max(2100),
  month: z.number().int().min(0).max(11),
  targetArs: z.number().nonnegative().default(0),
  targetReel: z.number().nonnegative().nullable().optional(),
  targetCanas: z.number().nonnegative().nullable().optional(),
  targetLineas: z.number().nonnegative().nullable().optional(),
  targetVisitas: z.number().int().nonnegative().nullable().optional(),
  updatedBy: z.string().nullable().optional(),
  updatedByEmail: z.string().nullable().optional(),
  updatedAt: dateOrString,
});
export type TargetFs = z.infer<typeof targetFsSchema>;

// Legacy target_altas: vdi_target_altas/{vendor_YYYYMM}
export const targetAltasFsSchema = z.object({
  legacyDocId: z.string().min(1),
  vendorKey: z.string().min(1),
  year: z.number().int().min(2020).max(2100),
  month: z.number().int().min(0).max(11),
  altaIds: z.array(z.string().min(1)).default([]),
  updatedBy: z.string().nullable().optional(),
  updatedAt: dateOrString,
});
export type TargetAltasFs = z.infer<typeof targetAltasFsSchema>;

// ---------- Visits + photos ----------
// Legacy: /visits/{visitId} con photos[] embedded (shape NO verificado
// en prod — algunos repos tienen subcoleccion /visits/{id}/photos).
// Soportamos AMBOS shapes: photos[] embedded y photos como string[]
// de ids (subcoleccion no leida aqui — F.9 test cubre ambos).

export const visitPhotoFsSchema = z.object({
  id: z.string().min(1).optional(),
  storagePath: z.string().min(1).max(512),
  bucket: z.string().min(1).max(128),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/heic']),
  sizeBytes: z.number().int().positive().max(20_971_520),
  capturedAt: dateOrString,
  sha256: z.string().regex(/^[0-9a-f]{64}$/).nullable().optional(),
});
export type VisitPhotoFs = z.infer<typeof visitPhotoFsSchema>;

export const visitFsSchema = z.object({
  id: z.string().min(1),
  clienteId: z.string().min(1),
  vendorKey: z.string().min(1),
  interactionType: z.enum(['visita', 'contacto']),
  formaContacto: z.string().max(32).nullable().optional(),
  ownerUid: z.string().min(1).max(128),
  createdByUid: z.string().min(1).max(128),
  onBehalfOf: z.boolean().default(false),
  fecha: z.string(), // YYYY-MM-DD
  tienda: z.string().min(1).max(256),
  provincia: z.string().max(64).nullable().optional(),
  localidad: z.string().max(128).nullable().optional(),
  comentario: z.string().max(2000).nullable().optional(),
  gpsStatus: z.enum(['ok', 'denied', 'skipped-quick', 'error', 'unavailable']).nullable().optional(),
  gpsLat: z.number().min(-90).max(90).nullable().optional(),
  gpsLon: z.number().min(-180).max(180).nullable().optional(),
  gpsAccuracyM: z.number().nonnegative().nullable().optional(),
  gpsCapturedAt: dateOrString,
  gpsDistanceM: z.number().nonnegative().nullable().optional(),
  gpsRefLat: z.number().min(-90).max(90).nullable().optional(),
  gpsRefLon: z.number().min(-180).max(180).nullable().optional(),
  gpsRefSource: z.string().max(64).nullable().optional(),
  gpsError: z.string().max(256).nullable().optional(),
  // photos puede venir como array embedded o ausente (subcoleccion).
  photos: z.array(visitPhotoFsSchema).default([]).optional(),
  updatedAt: dateOrString,
});
export type VisitFs = z.infer<typeof visitFsSchema>;

// ---------- Tasks ----------
export const taskFsSchema = z.object({
  id: z.string().min(1),
  vendorKey: z.string().min(1),
  clienteId: z.string().nullable().optional(),
  visitId: z.string().nullable().optional(),
  title: z.string().min(1).max(256),
  notes: z.string().max(2000).nullable().optional(),
  state: z.enum(['pending', 'in_progress', 'done', 'cancelled']).default('pending'),
  priority: z.enum(['low', 'normal', 'high']).default('normal'),
  dueDate: z.string().nullable().optional(), // YYYY-MM-DD
  completedAt: dateOrString,
  createdByUid: z.string().min(1).max(128),
  updatedAt: dateOrString,
});
export type TaskFs = z.infer<typeof taskFsSchema>;

// ---------- Notifications ----------
export const notificationFsSchema = z.object({
  id: z.string().min(1),
  idempotencyKey: z.string().min(1).max(128),
  type: z.enum([
    'waitlist_new',
    'waitlist_resolved',
    'pedido_confirmed',
    'pedido_pending_aged',
    'pedido_cancelled',
    'rendicion_approved',
    'rendicion_rejected',
    'alta_cliente_approved',
    'alta_cliente_rejected',
    'stock_asig_released',
    'task_assigned',
    'task_due_soon',
    'generic',
  ]),
  channel: z.enum(['email', 'in_app', 'push']).default('email'),
  targetUid: z.string().min(1).max(128),
  targetEmail: z.string().max(256).nullable().optional(),
  fromUid: z.string().min(1).max(128),
  fromEmail: z.string().max(256).nullable().optional(),
  title: z.string().min(1).max(256),
  body: z.string().max(4000).nullable().optional(),
  payload: z.record(z.string(), z.unknown()).nullable().optional(),
  state: z.enum(['queued', 'sent', 'failed', 'skipped']).default('queued'),
  sentAt: dateOrString,
  readAt: dateOrString,
  attempts: z.number().int().min(0).max(32).default(0),
  updatedAt: dateOrString,
});
export type NotificationFs = z.infer<typeof notificationFsSchema>;
