import type { BackorderRepository } from '../repositories/backorder.repository.js';
import type { StockRepository } from '../repositories/stock.repository.js';

/**
 * R18 Frente C §10.3 — FIFO virtual BO -> ASIG.
 *
 * Trigger: cuando reaparece stock para un SKU (p.ej. ingreso SAP o
 * ajuste manual), se absorben BOs en orden `created_at` ASC. El flujo:
 *   1. caller informa (sku, newStockQty) tras actualizar stock_snapshots.
 *   2. worker llama `backorderRepo.promoteBackordersFIFO(sku, newStockQty)`.
 *   3. absorbed[] devuelve los BO que cerraron total o parcial.
 *   4. **No reserva stock aqui**. La absorcion registra qty_cumplida;
 *      el flujo subsiguiente (liberacion ASIG) sigue igual.
 *
 * Importante:
 *   - Mantiene I5 (un solo escritor sobre stock_snapshots).
 *   - Si hay 2 updates stock concurrentes, cada uno promueve con su
 *     delta; el repo usa FOR UPDATE sobre backorder_items, asi que
 *     no hay doble-absorcion.
 */

export interface BoAsigFifoOptions {
  readonly sku: string;
  readonly newStockQty: number;
  readonly deposito?: string;
}

export interface BoAsigFifoResult {
  readonly sku: string;
  readonly absorbedCount: number;
  readonly fullyResolved: number;
  readonly remaining: number;
  readonly absorbed: Array<{ id: string; pedidoId: string; qty: number; resolved: boolean }>;
}

export function createBoAsigFifoWorker(
  backorderRepo: BackorderRepository,
  _stockRepo: StockRepository, // reservado para futuro: emision de ASIG rows.
) {
  async function tick(opts: BoAsigFifoOptions): Promise<BoAsigFifoResult> {
    if (!opts.sku) {
      throw new Error('sku_required');
    }
    const r = await backorderRepo.promoteBackordersFIFO(opts.sku, opts.newStockQty);
    const fullyResolved = r.absorbed.filter((a) => a.resolved).length;
    return {
      sku: opts.sku,
      absorbedCount: r.absorbed.length,
      fullyResolved,
      remaining: r.remaining,
      absorbed: r.absorbed,
    };
  }

  return { tick };
}

export type BoAsigFifoWorker = ReturnType<typeof createBoAsigFifoWorker>;
