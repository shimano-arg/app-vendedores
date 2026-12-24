import { z } from 'zod';
import { SKU_REGEX } from './producto.js';

/**
 * R14 Bloque B — Zod schemas del dominio transaccional interdependiente:
 * Pedidos (extensión), Stock Asignado, Backorder, Waitlist, Reparto.
 *
 * Los tipos se consumen tanto desde la API (Hono validator) como desde la web.
 */

// ===============================================================
// Pedido — extensión (I6 orderNumber + I7 source of truth)
// ===============================================================

export const PedidoSourceEnum = z.enum(['app', 'sap', 'asig', 'waitlist', 'reparto']);
export type PedidoSource = z.infer<typeof PedidoSourceEnum>;

export const PedidoLineaEstadoEnum = z.enum([
  'pending',
  'confirmed',
  'backorder',
  'asig',
  'invoiced',
  'cancelled',
  'recycled',
]);
export type PedidoLineaEstado = z.infer<typeof PedidoLineaEstadoEnum>;

/**
 * Payload para confirmar un pedido (POST /pedidos/:id/confirm).
 *
 * El body es opcional: si vacío, usa las líneas ya cargadas (default).
 * Si viene con `lineas`, reemplaza las líneas del pedido antes de confirmar.
 */
export const PedidoConfirmSchema = z.object({
  syncBatchId: z.string().min(1).max(64).optional(),
});
export type PedidoConfirmPayload = z.infer<typeof PedidoConfirmSchema>;

// ===============================================================
// Stock Asignado (I9: asignación manual admin)
// ===============================================================

export const AsigAssignSchema = z.object({
  pedidoId: z.string().min(1).max(64),
  pedidoLineaId: z.string().min(1).max(64),
  sku: z.string().regex(SKU_REGEX),
  deposito: z.string().min(1).max(32).default('11'),
  qty: z.number().int().positive(),
});
export type AsigAssignPayload = z.infer<typeof AsigAssignSchema>;

export const AsigReleaseSchema = z.object({
  asigId: z.string().min(1).max(64),
});
export type AsigReleasePayload = z.infer<typeof AsigReleaseSchema>;

export const AsigRecordSchema = z.object({
  id: z.string(),
  pedidoId: z.string(),
  pedidoLineaId: z.string(),
  sku: z.string(),
  deposito: z.string(),
  qtyAsignada: z.number().int().nonnegative(),
  qtyEntregada: z.number().int().nonnegative(),
  assignedBy: z.string(),
  assignedAt: z.string().datetime(),
  releasedAt: z.string().datetime().nullable(),
});
export type AsigRecord = z.infer<typeof AsigRecordSchema>;

// ===============================================================
// Backorder (I2, I8)
// ===============================================================

export const BackorderRecordSchema = z.object({
  id: z.string(),
  pedidoId: z.string(),
  pedidoLineaId: z.string(),
  sku: z.string(),
  qtyPendiente: z.number().int().nonnegative(),
  qtyCumplida: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  resolvedAt: z.string().datetime().nullable(),
});
export type BackorderRecord = z.infer<typeof BackorderRecordSchema>;

// ===============================================================
// Waitlist (I3: NO reserva stock)
// ===============================================================

export const WaitlistItemInputSchema = z.object({
  sku: z.string().regex(SKU_REGEX),
  cantidad: z.number().int().positive(),
  precioUnitario: z.number().nonnegative(),
});
export type WaitlistItemInput = z.infer<typeof WaitlistItemInputSchema>;

export const WaitlistCreateSchema = z.object({
  vendedorId: z.string().min(1).max(64),
  clienteId: z.string().min(1).max(64),
  items: z.array(WaitlistItemInputSchema).min(1).max(200),
  notas: z.string().max(1024).optional(),
});
export type WaitlistCreatePayload = z.infer<typeof WaitlistCreateSchema>;

export const WaitlistMaterializeSchema = z.object({
  waitlistId: z.string().min(1).max(64),
});
export type WaitlistMaterializePayload = z.infer<typeof WaitlistMaterializeSchema>;

// ===============================================================
// Reparto (I4: consume ASIG, no vende)
// ===============================================================

export const RepartoStateEnum = z.enum(['planificado', 'en_ruta', 'entregado', 'cancelado']);
export type RepartoState = z.infer<typeof RepartoStateEnum>;

export const RepartoCreateSchema = z.object({
  ruta: z.string().min(1).max(64),
  choferId: z.string().max(64).optional(),
  fechaSalida: z.string().datetime().or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
});
export type RepartoCreatePayload = z.infer<typeof RepartoCreateSchema>;

export const RepartoAddItemSchema = z.object({
  repartoId: z.string().min(1).max(64),
  stockAsignadoId: z.string().min(1).max(64),
  qtyAEntregar: z.number().int().positive(),
});
export type RepartoAddItemPayload = z.infer<typeof RepartoAddItemSchema>;

/**
 * R24 P11.C (D3): `qtyEntregada=0` representa "no entrega" (status pendiente)
 * para habilitar el flujo legacy all-or-nothing. El backend valida el rango
 * real contra `qtyAEntregar` y, si `REPARTO_PARCIAL_ENABLED=false` (default),
 * rechaza valores intermedios (`0 < qtyEntregada < qtyAEntregar`).
 */
export const RepartoMarkDeliveredSchema = z.object({
  repartoItemId: z.string().min(1).max(64),
  qtyEntregada: z.number().int().nonnegative(),
});
export type RepartoMarkDeliveredPayload = z.infer<typeof RepartoMarkDeliveredSchema>;
