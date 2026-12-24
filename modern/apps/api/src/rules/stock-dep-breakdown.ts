/**
 * R19 Frente B §8.g — Dep 11/12 breakdown correcto en getStockBreakdown.
 *
 * Contexto (Project Shimano dep 12 — feedback v1575/v1576):
 *   - Dep 11 = deposito fisico ventas inmediatas (CABA Shimano).
 *   - Dep 12 = deposito transito (Pablo reparte ANTES que dep 11,
 *     6-7 dias de holgura).
 *
 * Modos (preservados de R18 §10.6):
 *   - 'for-sale'    : SOLO dep 11 libre. NO cuenta dep 12 ni transito dep 11.
 *                     Regla: no se puede vender lo que no esta en 11.
 *   - 'for-reserve' : dep 11 libre + dep 11 libre_transito + dep 12 libre.
 *                     Reservas tienen holgura 6-7d (Pablo reparte dep 12).
 *   - 'for-reparto' : dep 11 libre + dep 12 libre. Pablo YA retiro del 12.
 *
 * Invariante dura:
 *   for-reserve.total >= for-sale.total
 *   for-reserve.total >= for-reparto.total
 *   (dep 12 libre nunca es negativo; transito dep 11 nunca es negativo)
 *
 * Esta regla implementa la computacion pura. Los repos (stock.repository)
 * la consumen con los niveles reales de dep11/dep12.
 */

export type StockBreakdownMode = 'for-sale' | 'for-reserve' | 'for-reparto';

export interface StockLevels {
  readonly libre: number;
  readonly reservado: number;
  readonly libreTransito: number;
}

export interface StockBreakdownResult {
  readonly sku: string;
  readonly mode: StockBreakdownMode;
  readonly total: number;
  readonly dep11: StockLevels | null;
  readonly dep12: StockLevels | null;
  readonly components: {
    readonly dep11Free: number;
    readonly dep11Transit: number;
    readonly dep12Free: number;
  };
}

/**
 * Computacion pura del breakdown. Fail-fast en args invalidos.
 */
export function computeStockBreakdown(
  sku: string,
  mode: StockBreakdownMode,
  dep11: StockLevels | null,
  dep12: StockLevels | null,
): StockBreakdownResult {
  if (!sku) throw new Error('sku_required');

  const dep11Free = Math.max(0, dep11?.libre ?? 0);
  const dep11Transit = Math.max(0, dep11?.libreTransito ?? 0);
  const dep12Free = Math.max(0, dep12?.libre ?? 0);

  let total: number;
  switch (mode) {
    case 'for-sale':
      total = dep11Free;
      break;
    case 'for-reserve':
      total = dep11Free + dep11Transit + dep12Free;
      break;
    case 'for-reparto':
      total = dep11Free + dep12Free;
      break;
    default: {
      // Exhaustive guard — TypeScript assert.
      const _exhaustive: never = mode;
      throw new Error(`unknown_mode:${String(_exhaustive)}`);
    }
  }

  return {
    sku,
    mode,
    total,
    dep11,
    dep12,
    components: { dep11Free, dep11Transit, dep12Free },
  };
}

/**
 * Valida invariantes del breakdown (util para tests y defensive asserts).
 */
export function validateBreakdownInvariants(
  forSale: StockBreakdownResult,
  forReserve: StockBreakdownResult,
  forReparto: StockBreakdownResult,
): { valid: boolean; violations: ReadonlyArray<string> } {
  const violations: string[] = [];
  if (forReserve.total < forSale.total) {
    violations.push(`for-reserve(${forReserve.total}) < for-sale(${forSale.total})`);
  }
  if (forReserve.total < forReparto.total) {
    violations.push(`for-reserve(${forReserve.total}) < for-reparto(${forReparto.total})`);
  }
  if (forReparto.total < forSale.total) {
    // Nota: for-reparto >= for-sale debería cumplirse (ambos cuentan dep 11
    // libre; for-reparto suma dep 12 libre adicional).
    violations.push(`for-reparto(${forReparto.total}) < for-sale(${forSale.total})`);
  }
  return { valid: violations.length === 0, violations };
}
