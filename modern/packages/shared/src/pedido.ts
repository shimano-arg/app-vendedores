import { z } from 'zod';

/**
 * Estados cerrados (segun modelo F1 Planner + Backorder actual).
 * Ver project_planner_kanban.md y project_backorder_plan.md.
 */
export const PedidoState = z.enum([
  'draft',
  'pending',
  'confirmed',
  'backorder',
  'invoiced',
  'cancelled',
]);
export type PedidoStateT = z.infer<typeof PedidoState>;

/**
 * Linea de pedido. precioUnitario en ARS con 2 decimales.
 * origen distingue sincronico (SAP) vs asincronico (app).
 */
export const PedidoLineaSchema = z.object({
  sku: z.string().regex(/^[A-Z0-9-]{3,32}$/i),
  cantidad: z.number().int().positive(),
  precioUnitario: z.number().nonnegative(),
  origen: z.enum(['app', 'sap', 'asig']).optional(),
});
export type PedidoLinea = z.infer<typeof PedidoLineaSchema>;

/**
 * Payload para CREAR un pedido (POST /pedidos).
 */
export const PedidoCreateSchema = z.object({
  vendedorId: z.string().min(1).max(64),
  clienteId: z.string().min(1).max(64),
  lineas: z.array(PedidoLineaSchema).min(1).max(200),
  notas: z.string().max(1024).optional(),
});
export type PedidoCreate = z.infer<typeof PedidoCreateSchema>;

/**
 * Pedido persistido (respuesta GET /pedidos/:id).
 */
export const PedidoSchema = PedidoCreateSchema.extend({
  id: z.string().min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime().optional(),
  state: PedidoState,
  docNum: z.number().int().positive().optional(),
});
export type Pedido = z.infer<typeof PedidoSchema>;
