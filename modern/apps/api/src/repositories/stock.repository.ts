import type { Kysely, Transaction } from 'kysely';
import type { DatabaseR14 } from '@shimano/db';

/**
 * Stock repo (R14 Bloque B).
 *
 * Expone:
 *   - getDisponible(sku, deposito)
 *   - reserve(sku, deposito, qty)       (confirm → reservado)
 *   - release(sku, deposito, qty)       (cancelar reserva)
 *   - commitDelivery(sku, deposito, qty) (reparto entrega → sale del reservado)
 *
 * Todas las operaciones mutantes aceptan una `Transaction` opcional para
 * participar en la transacción del pedido (I5). Si no viene trx, crean su
 * propia conexión — útil para debugging pero NO para el flujo transaccional.
 */

export class InsufficientStockError extends Error {
  readonly code = 'insufficient_stock';
  constructor(
    public readonly sku: string,
    public readonly deposito: string,
    public readonly requested: number,
    public readonly available: number,
  ) {
    super(`insufficient_stock sku=${sku} dep=${deposito} req=${requested} avail=${available}`);
  }
}

export interface StockLevels {
  readonly sku: string;
  readonly deposito: string;
  readonly libre: number;
  readonly reservado: number;
  readonly libreTransito: number;
}

type Trx = Transaction<DatabaseR14> | Kysely<DatabaseR14>;

/**
 * Fixtures sintéticos para modo sin DB (tests unit).
 * Stock disponible por SKU (dep 11).
 */
const FIXTURE_STOCK: Record<string, StockLevels> = {
  'SKU-DEMO-001': { sku: 'SKU-DEMO-001', deposito: '11', libre: 50, reservado: 0, libreTransito: 0 },
  'SKU-DEMO-002': { sku: 'SKU-DEMO-002', deposito: '11', libre: 10, reservado: 0, libreTransito: 0 },
  'SKU-DEMO-003': { sku: 'SKU-DEMO-003', deposito: '11', libre: 0, reservado: 0, libreTransito: 5 },
  'SKU-DEMO-004': { sku: 'SKU-DEMO-004', deposito: '11', libre: 100, reservado: 0, libreTransito: 0 },
  'SKU-DEMO-005': { sku: 'SKU-DEMO-005', deposito: '11', libre: 3, reservado: 0, libreTransito: 0 },
};

export interface StockRepoDeps {
  readonly db?: Kysely<DatabaseR14>;
}

export function createStockRepository(deps: StockRepoDeps = {}) {
  const { db } = deps;
  const fixtureState = new Map<string, StockLevels>();
  for (const [k, v] of Object.entries(FIXTURE_STOCK)) fixtureState.set(k, { ...v });

  async function getLevels(sku: string, deposito: string, trx?: Trx): Promise<StockLevels | null> {
    if (!db) {
      return fixtureState.get(sku) ?? null;
    }
    const row = await (trx ?? db)
      .selectFrom('stock_snapshots')
      .selectAll()
      .where('sku', '=', sku)
      .where('deposito', '=', deposito)
      .executeTakeFirst();
    if (!row) return null;
    return {
      sku: row.sku,
      deposito: row.deposito,
      libre: row.libre,
      reservado: row.reservado,
      libreTransito: row.libre_transito,
    };
  }

  return {
    /**
     * Devuelve el stock libre disponible (no reservado). Si no hay snapshot → 0.
     * Equivalente del getDisp legacy.
     */
    async getDisponible(sku: string, deposito = '11', trx?: Trx): Promise<number> {
      const levels = await getLevels(sku, deposito, trx);
      return levels ? levels.libre : 0;
    },

    async getLevels(sku: string, deposito = '11', trx?: Trx): Promise<StockLevels | null> {
      return getLevels(sku, deposito, trx);
    },

    /**
     * Reserva stock: libre -= qty, reservado += qty. Atómico.
     * Falla con InsufficientStockError si libre < qty.
     */
    async reserve(sku: string, deposito: string, qty: number, trx?: Trx): Promise<void> {
      if (qty <= 0) throw new Error('qty must be positive');
      if (!db) {
        const cur = fixtureState.get(sku);
        if (!cur || cur.libre < qty) {
          throw new InsufficientStockError(sku, deposito, qty, cur?.libre ?? 0);
        }
        fixtureState.set(sku, { ...cur, libre: cur.libre - qty, reservado: cur.reservado + qty });
        return;
      }
      const executor = trx ?? db;
      // SELECT ... FOR UPDATE para evitar race condition.
      const current = await executor
        .selectFrom('stock_snapshots')
        .select(['libre', 'reservado'])
        .where('sku', '=', sku)
        .where('deposito', '=', deposito)
        .forUpdate()
        .executeTakeFirst();
      if (!current || current.libre < qty) {
        throw new InsufficientStockError(sku, deposito, qty, current?.libre ?? 0);
      }
      await executor
        .updateTable('stock_snapshots')
        .set({
          libre: current.libre - qty,
          reservado: current.reservado + qty,
          as_of: new Date().toISOString(),
        })
        .where('sku', '=', sku)
        .where('deposito', '=', deposito)
        .execute();
    },

    /**
     * Libera reserva: reservado -= qty, libre += qty.
     */
    async release(sku: string, deposito: string, qty: number, trx?: Trx): Promise<void> {
      if (qty <= 0) throw new Error('qty must be positive');
      if (!db) {
        const cur = fixtureState.get(sku);
        if (!cur || cur.reservado < qty) {
          throw new Error(`cannot_release: reservado=${cur?.reservado ?? 0} < qty=${qty}`);
        }
        fixtureState.set(sku, { ...cur, libre: cur.libre + qty, reservado: cur.reservado - qty });
        return;
      }
      const executor = trx ?? db;
      const current = await executor
        .selectFrom('stock_snapshots')
        .select(['libre', 'reservado'])
        .where('sku', '=', sku)
        .where('deposito', '=', deposito)
        .forUpdate()
        .executeTakeFirst();
      if (!current || current.reservado < qty) {
        throw new Error(`cannot_release: reservado=${current?.reservado ?? 0} < qty=${qty}`);
      }
      await executor
        .updateTable('stock_snapshots')
        .set({
          libre: current.libre + qty,
          reservado: current.reservado - qty,
          as_of: new Date().toISOString(),
        })
        .where('sku', '=', sku)
        .where('deposito', '=', deposito)
        .execute();
    },

    /**
     * Commit de entrega (reparto): reservado -= qty. No incrementa libre
     * porque la unidad salió físicamente del depósito.
     */
    async commitDelivery(sku: string, deposito: string, qty: number, trx?: Trx): Promise<void> {
      if (qty <= 0) throw new Error('qty must be positive');
      if (!db) {
        const cur = fixtureState.get(sku);
        if (!cur || cur.reservado < qty) {
          throw new Error(`cannot_commit: reservado=${cur?.reservado ?? 0} < qty=${qty}`);
        }
        fixtureState.set(sku, { ...cur, reservado: cur.reservado - qty });
        return;
      }
      const executor = trx ?? db;
      const current = await executor
        .selectFrom('stock_snapshots')
        .select(['reservado'])
        .where('sku', '=', sku)
        .where('deposito', '=', deposito)
        .forUpdate()
        .executeTakeFirst();
      if (!current || current.reservado < qty) {
        throw new Error(`cannot_commit: reservado=${current?.reservado ?? 0} < qty=${qty}`);
      }
      await executor
        .updateTable('stock_snapshots')
        .set({
          reservado: current.reservado - qty,
          as_of: new Date().toISOString(),
        })
        .where('sku', '=', sku)
        .where('deposito', '=', deposito)
        .execute();
    },

    /**
     * R18 §10.6 — breakdown de stock con contexto.
     *
     * Modos:
     *   - 'for-sale'    : solo dep 11 (ventas inmediatas, no cuenta transito).
     *   - 'for-reserve' : dep 11 + libre_transito dep 11 + libre dep 12
     *                     (reservas con holgura 6-7d; Pablo reparte dep 12).
     *   - 'for-reparto' : dep 11 + libre dep 12 (Pablo YA retiro del 12).
     *
     * Regla critica (feedback v1575/v1576 shimano_dep12):
     *   - Pablo reparte dep 12 antes que dep 11 (6-7 dias antes).
     *   - Por eso 'for-reserve' puede sumar dep 12 como holgura.
     *   - 'for-sale' NO suma dep 12 para no vender lo que no esta en 11.
     */
    async computeStockBreakdown(
      sku: string,
      mode: 'for-sale' | 'for-reserve' | 'for-reparto',
      trx?: Trx,
    ): Promise<{
      sku: string;
      mode: typeof mode;
      total: number;
      dep11: StockLevels | null;
      dep12: StockLevels | null;
    }> {
      const dep11 = await getLevels(sku, '11', trx);
      const dep12 = await getLevels(sku, '12', trx);

      function dep11Free(): number {
        return dep11?.libre ?? 0;
      }
      function dep11Transit(): number {
        return dep11?.libreTransito ?? 0;
      }
      function dep12Free(): number {
        return dep12?.libre ?? 0;
      }

      let total: number;
      switch (mode) {
        case 'for-sale':
          total = dep11Free();
          break;
        case 'for-reserve':
          total = dep11Free() + dep11Transit() + dep12Free();
          break;
        case 'for-reparto':
          total = dep11Free() + dep12Free();
          break;
      }
      return { sku, mode, total, dep11, dep12 };
    },

    /**
     * Listado snapshot de todos los niveles de stock (para exports).
     * En fixture mode usa el mapa en memoria.
     * En DB mode filtra por deposito.
     */
    async list(deposito: string): Promise<readonly StockLevels[]> {
      if (!db) {
        return Array.from(fixtureState.values())
          .filter((l) => l.deposito === deposito)
          .map((l) => ({ ...l }));
      }
      const rows = await db
        .selectFrom('stock_snapshots')
        .selectAll()
        .where('deposito', '=', deposito)
        .orderBy('sku', 'asc')
        .execute();
      return rows.map((r) => ({
        sku: r.sku,
        deposito: r.deposito,
        libre: r.libre,
        reservado: r.reservado,
        libreTransito: r.libre_transito,
      }));
    },

    /**
     * Fixture-only: helper para tests que necesitan inyectar stock inicial.
     * No-op en modo DB real.
     */
    _fixtureSet(sku: string, levels: Partial<Omit<StockLevels, 'sku'>>): void {
      if (db) return;
      const current = fixtureState.get(sku) ?? {
        sku,
        deposito: levels.deposito ?? '11',
        libre: 0,
        reservado: 0,
        libreTransito: 0,
      };
      fixtureState.set(sku, { ...current, ...levels, sku });
    },

    _fixtureReset(): void {
      fixtureState.clear();
      for (const [k, v] of Object.entries(FIXTURE_STOCK)) fixtureState.set(k, { ...v });
    },
  };
}

export type StockRepository = ReturnType<typeof createStockRepository>;
