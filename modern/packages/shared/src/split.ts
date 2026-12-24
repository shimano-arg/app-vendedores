/**
 * Split de línea de pedido (I2, I8).
 *
 * Port a TypeScript del algoritmo pure de src/pure/pedido-split.js del legacy
 * (`splitPedidoLine`). Determinístico, 100% función pura — no toca DB.
 *
 * Regla (confirmada por Mariano 2026-08-24):
 *   - getDisp(sku) >= qty       → 1 línea confirmed con cantidad=qty
 *   - getDisp(sku) === 0        → 1 línea backorder con cantidad=qty
 *   - 0 < getDisp(sku) < qty    → 2 líneas:
 *       {cantidad: disp,         estado: 'confirmed'}
 *       {cantidad: qty - disp,   estado: 'backorder'}
 */

import type { PedidoLineaEstado } from './transaccional.js';

export interface SplitInputLine {
  readonly sku: string;
  readonly cantidad: number;
  readonly precioUnitario: number;
}

export interface SplitOutputLine {
  readonly sku: string;
  readonly cantidad: number;
  readonly qtyOpen: number;
  readonly precioUnitario: number;
  readonly estado: PedidoLineaEstado;
  readonly origen: 'app' | 'sap' | 'asig';
}

/**
 * Aplica split a una línea cruda contra un lookup de disponibilidad.
 *
 * @param line     línea cruda del picker (sku + qty + precio).
 * @param getDisp  función que devuelve el stock disponible para el SKU en dep 11.
 *                 Si no provee, se asume 0 (todo BO) — comportamiento seguro.
 */
export function splitPedidoLine(
  line: SplitInputLine,
  getDisp?: (sku: string) => number,
): readonly SplitOutputLine[] {
  const qty = Math.max(0, Math.floor(line.cantidad));
  if (qty === 0) return [];

  const disp = Math.max(0, Math.floor(getDisp?.(line.sku) ?? 0));

  // Caso trivial: 100% confirmed o 100% backorder.
  if (disp >= qty) {
    return [
      {
        sku: line.sku,
        cantidad: qty,
        qtyOpen: qty,
        precioUnitario: line.precioUnitario,
        estado: 'confirmed',
        origen: 'app',
      },
    ];
  }

  if (disp === 0) {
    return [
      {
        sku: line.sku,
        cantidad: qty,
        qtyOpen: qty,
        precioUnitario: line.precioUnitario,
        estado: 'backorder',
        origen: 'app',
      },
    ];
  }

  // Split 0 < disp < qty.
  const faltante = qty - disp;
  return [
    {
      sku: line.sku,
      cantidad: disp,
      qtyOpen: disp,
      precioUnitario: line.precioUnitario,
      estado: 'confirmed',
      origen: 'app',
    },
    {
      sku: line.sku,
      cantidad: faltante,
      qtyOpen: faltante,
      precioUnitario: line.precioUnitario,
      estado: 'backorder',
      origen: 'app',
    },
  ];
}
