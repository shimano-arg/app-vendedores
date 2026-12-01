import type { Kysely, Transaction } from 'kysely';
import { sql } from 'kysely';
import type { DatabaseR14 } from '@shimano/db';

/**
 * R19 Frente B §8.b — FIFO BO→ASIG persistido + SERIALIZABLE.
 *
 * Diferencia vs R18:
 *   - R18 ordenaba por `created_at` ASC (sin indice dedicado + sin
 *     marcador persistente FIFO). Si dos lineas tenian el mismo
 *     `created_at`, el orden era indeterminado.
 *   - R19 persiste `pedido_lineas.fifo_index` (BIGINT) por SKU. Al
 *     entrar a estado='backorder' por primera vez, se asigna el
 *     siguiente entero libre para ese SKU. El orden FIFO queda fijo.
 *
 * Invariantes:
 *   1. `fifo_index` es monotonicamente creciente por SKU, con huecos
 *      (porque las lineas cerradas no se renumeran).
 *   2. Al promover BO→ASIG, se consumen las lineas en orden
 *      `fifo_index ASC` filtrando `estado = 'backorder'`.
 *   3. La transaccion se ejecuta en isolation SERIALIZABLE para que
 *      2 updates concurrentes de stock no absorban el mismo backlog.
 *
 * Fixture mode (sin db):
 *   - `allocateFifoIndex` y `promoteFifo` operan sobre un array in-memory
 *     que simula la tabla.
 */

export interface PedidoLineaBO {
  readonly id: string;
  readonly pedidoId: string;
  readonly sku: string;
  readonly estado: string; // 'backorder' | 'confirmed' | ...
  readonly qtyOpen: number;
  readonly fifoIndex: number | null;
  readonly createdAt: string;
}

export interface FifoPromoteResult {
  readonly absorbed: ReadonlyArray<{
    readonly lineaId: string;
    readonly pedidoId: string;
    readonly qty: number;
    readonly fifoIndex: number;
    readonly resolved: boolean;
  }>;
  readonly remaining: number;
  readonly consumedQty: number;
}

/**
 * Asigna el siguiente fifo_index para una linea que entra a backorder.
 * SERIALIZABLE: la seleccion del max + insert es atomica.
 *
 * Pure (fixture) version acepta una referencia al array simulado.
 */
export function allocateFifoIndexFixture(
  lineas: PedidoLineaBO[],
  sku: string,
): number {
  // max(fifo_index) para ese SKU, incluyendo cerradas (para historial).
  const indexes = lineas
    .filter((l) => l.sku === sku && l.fifoIndex != null)
    .map((l) => l.fifoIndex as number);
  const max = indexes.length > 0 ? Math.max(...indexes) : 0;
  return max + 1;
}

export async function allocateFifoIndexDb(
  trx: Transaction<DatabaseR14> | Kysely<DatabaseR14>,
  sku: string,
): Promise<number> {
  // Dentro de SERIALIZABLE, el SELECT+INSERT es seguro contra skew
  // porque cualquier commit concurrente de otra fila con mismo SKU
  // genera serialization_failure al 2do commit, forzando retry.
  const row = await trx
    .selectFrom('pedido_lineas')
    .select(sql<number | null>`MAX(fifo_index)`.as('max_fifo'))
    .where('sku', '=', sku)
    .executeTakeFirst();
  const current = row?.max_fifo ?? 0;
  return (current ?? 0) + 1;
}

/**
 * Promote BO→ASIG: consume `newStockQty` unidades del backlog BO en
 * orden FIFO (fifo_index ASC). Pure fixture version.
 *
 * Esta funcion NO hace writes — solo decide las cantidades. El caller
 * (repo o worker) emite los INSERTs en stock_asignado + UPDATEs en
 * pedido_lineas dentro de la misma transaccion.
 */
export function planFifoPromotion(
  lineas: ReadonlyArray<PedidoLineaBO>,
  sku: string,
  newStockQty: number,
): FifoPromoteResult {
  if (newStockQty <= 0) {
    return { absorbed: [], remaining: 0, consumedQty: 0 };
  }

  // Filtrar backorder activos del SKU, ordenar FIFO.
  const candidates = lineas
    .filter((l) => l.sku === sku && l.estado === 'backorder' && l.qtyOpen > 0 && l.fifoIndex != null)
    .sort((a, b) => (a.fifoIndex as number) - (b.fifoIndex as number));

  const absorbed: Array<{
    readonly lineaId: string;
    readonly pedidoId: string;
    readonly qty: number;
    readonly fifoIndex: number;
    readonly resolved: boolean;
  }> = [];
  let remaining = newStockQty;
  let consumedQty = 0;

  for (const l of candidates) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, l.qtyOpen);
    const resolved = take >= l.qtyOpen;
    absorbed.push({
      lineaId: l.id,
      pedidoId: l.pedidoId,
      qty: take,
      fifoIndex: l.fifoIndex as number,
      resolved,
    });
    remaining -= take;
    consumedQty += take;
  }

  // 'remaining' aqui es cuantas unidades del newStockQty quedan sin
  // asignar porque ya no hay BO a absorber.
  return {
    absorbed,
    remaining,
    consumedQty,
  };
}

/**
 * Validacion: 2 planes concurrentes NO pueden absorber la misma unidad.
 * En DB real la isolation SERIALIZABLE previene esto; en fixture lo
 * verificamos con un lock in-memory (solo para tests).
 */
export class FifoLock {
  private _held: boolean = false;
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this._held) {
      throw new Error('fifo_concurrent_write_rejected');
    }
    this._held = true;
    try {
      return await fn();
    } finally {
      this._held = false;
    }
  }
}
