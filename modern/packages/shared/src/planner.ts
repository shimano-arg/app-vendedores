import { z } from 'zod';

/**
 * R15 Bloque C §9 — Planner (módulo 17).
 *
 * Port del legacy:
 *   - `functions/core/planner-compute-column.js`  (compute rules)
 *   - `src/pure/planner-column-age.js`            (ageing helper, no incluido aquí)
 *   - UI panel `#pane-planner` en `index.html`    (filtros)
 *
 * Reglas (v1037 2026-09-22):
 *   1. any(line.qtyInvoiced > 0)    → 'facturar'
 *   2. state='confirmed' && docNum  → 'ordenes'
 *   3. state='confirmed' && !docNum → 'oferta'
 *   4. else                         → 'lista_espera'
 *
 * Nota: 'cobrado' en legacy depende de `plannerStage`/`paidStatus` (Firestore).
 * El schema PG R14 todavía no tiene esas columnas. Mantenemos el enum
 * cerrado (con 'cobrado' incluido) para no romper el contrato cliente.
 */

export const PlannerColumnEnum = z.enum([
  'lista_espera',
  'oferta',
  'ordenes',
  'facturar',
  'cobrado',
]);
export type PlannerColumn = z.infer<typeof PlannerColumnEnum>;

/**
 * Card individual del Kanban. 1 card = 1 pedido (header).
 */
export const PlannerCardSchema = z.object({
  pedidoId: z.string().min(1).max(64),
  vendedorId: z.string().min(1).max(64),
  clienteId: z.string().min(1).max(64),
  state: z.enum(['draft', 'pending', 'confirmed', 'backorder', 'invoiced', 'cancelled']),
  column: PlannerColumnEnum,
  docNum: z.number().int().nonnegative().nullable(),
  orderNumber: z.number().int().nonnegative().nullable(),
  source: z.enum(['app', 'sap', 'asig', 'waitlist', 'reparto']),
  linesCount: z.number().int().nonnegative(),
  totalQtyOpen: z.number().int().nonnegative(),
  totalQtyInvoiced: z.number().int().nonnegative(),
  totalBrutoArs: z.number().nonnegative(),
  hasBackorderLine: z.boolean(),
  hasAsigLine: z.boolean(),
  confirmedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type PlannerCard = z.infer<typeof PlannerCardSchema>;

/**
 * Query params para GET /planner.
 * - `from`/`to`: filtrar por `confirmed_at` (o `created_at` si sin confirm).
 * - `vendedor`: filtrar por `vendedor_id` (admin solo; vendedor fuerza el suyo).
 * - `column`: filtrar por columna Kanban.
 */
export const PlannerQuerySchema = z.object({
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  vendedor: z.string().min(1).max(64).optional(),
  column: PlannerColumnEnum.optional(),
});
export type PlannerQuery = z.infer<typeof PlannerQuerySchema>;

/**
 * Respuesta agrupada por columna (shape que el Kanban UI espera).
 */
export const PlannerBoardSchema = z.object({
  columns: z.partialRecord(PlannerColumnEnum, z.array(PlannerCardSchema)),
  total: z.number().int().nonnegative(),
  countByColumn: z.partialRecord(PlannerColumnEnum, z.number().int().nonnegative()),
  asOf: z.string().datetime(),
});
export type PlannerBoard = z.infer<typeof PlannerBoardSchema>;

/**
 * Pure function: computa la columna Kanban a partir del shape de pedido.
 * Port 1-a-1 de `functions/core/planner-compute-column.js` adaptado al
 * modelo PG R14 (sin plannerStage/paidStatus todavía).
 */
export interface PlannerComputeInput {
  readonly state: PlannerCard['state'];
  readonly docNum: number | null;
  readonly lines: ReadonlyArray<{
    readonly qtyInvoiced?: number;
    readonly estado?: PlannerCard['state'] | 'asig' | 'recycled' | 'pending';
  }>;
}

export function computePlannerColumn(p: PlannerComputeInput): PlannerColumn {
  // Rule 1: cualquier línea facturada → 'facturar'.
  if (p.lines.some((l) => (l.qtyInvoiced ?? 0) > 0 || l.estado === 'invoiced')) {
    return 'facturar';
  }
  // Rule 2: confirmed + docNum → 'ordenes'.
  if (p.state === 'confirmed' && p.docNum !== null && p.docNum !== undefined) {
    return 'ordenes';
  }
  // Rule 3: confirmed sin docNum → 'oferta'.
  if (p.state === 'confirmed') {
    return 'oferta';
  }
  // Rule 4: default → 'lista_espera'.
  return 'lista_espera';
}
