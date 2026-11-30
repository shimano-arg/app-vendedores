/**
 * Zod schemas para validar records provenientes de Firestore (o fixtures)
 * antes de insertar en PG. Alineado con F8_MIGRACION_DATOS_DISENO.md §3.
 */

import { z } from 'zod';

export const productoFsSchema = z.object({
  sku: z.string().regex(/^[A-Za-z0-9-]{3,32}$/),
  nombre: z.string().min(1).max(256),
  marca: z.enum(['SHIMANO', 'PESCA', 'BIKE', 'OTROS']).nullable().optional(),
  familia: z.string().nullable().optional(),
  subfamilia: z.string().nullable().optional(),
  precio_lista: z.number().nonnegative(),
  moneda: z.enum(['ARS', 'USD']).default('ARS'),
  activo: z.boolean().default(true),
  createdAt: z.string().datetime().or(z.date()).nullable().optional(),
  updatedAt: z.string().datetime().or(z.date()).nullable().optional(),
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
  createdAt: z.string().datetime().or(z.date()).nullable().optional(),
  updatedAt: z.string().datetime().or(z.date()).nullable().optional(),
});
export type ClienteFs = z.infer<typeof clienteFsSchema>;

export const vendedorFsSchema = z.object({
  id: z.string().min(1),
  nombre: z.string().min(1).max(128),
  email: z.string().email().nullable().optional(),
  zona: z.string().nullable().optional(),
  activo: z.boolean().default(true),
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
  createdAt: z.string().datetime().or(z.date()).nullable().optional(),
  updatedAt: z.string().datetime().or(z.date()).nullable().optional(),
});
export type PedidoFs = z.infer<typeof pedidoFsSchema>;

export const stockSnapshotFsSchema = z.object({
  sku: z.string(),
  deposito: z.string(),
  libre: z.number().int().nonnegative(),
  reservado: z.number().int().nonnegative(),
  libreTransito: z.number().int().nonnegative().default(0),
  asOf: z.string().datetime().or(z.date()),
});
export type StockSnapshotFs = z.infer<typeof stockSnapshotFsSchema>;
