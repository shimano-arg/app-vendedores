import { z } from 'zod';

/**
 * Snapshot de stock por SKU y deposito. Equivalente a la sub-coleccion
 * stock_snapshots de Firestore (ver reference_quilgym_audit_stock_desfase.md
 * para el precedente de desfase stock_real vs lote_items).
 *
 * libre: stock libre disponible (no reservado).
 * reservado: en ASIG/confirmed.
 * libreTransito: dep 12 transito reparto (ver project_shimano_dep12_transito_reparto.md).
 */
export const StockSnapshotSchema = z.object({
  sku: z.string().regex(/^[A-Z0-9-]{3,32}$/i),
  deposito: z.string().min(1).max(32),
  libre: z.number().int().nonnegative(),
  reservado: z.number().int().nonnegative(),
  libreTransito: z.number().int().nonnegative().default(0),
  asOf: z.string().datetime(),
});
export type StockSnapshot = z.infer<typeof StockSnapshotSchema>;
