import { sql, type Kysely } from 'kysely';
import type { DatabaseR14 } from '@shimano/db';
import {
  RESERVA_TTL_DAYS,
  TTL_DAYS,
  shouldExpire,
  type AsigLineaTtl,
} from '../rules/asig-ttl.js';
import type { StockRepository } from '../repositories/stock.repository.js';

/**
 * R24 P11.H — ASIG TTL worker (daily, 03:00 ART).
 *
 * Migra `functions/core/asig-ttl-core.js` v1274 al stack moderno.
 *
 * Contrato:
 *   - Scan diario de `stock_asignado` con state='activo' y
 *     assigned_at <= NOW() - INTERVAL '60 days'.
 *   - Por cada linea, transaccion:
 *       1. SELECT ... FOR UPDATE (pin la fila).
 *       2. Re-check (`shouldExpire`) dentro de la tx -> idempotencia
 *          vs. race con admin manual (release) o segundo tick.
 *       3. UPDATE stock_asignado SET state='expired', expired_at=NOW()
 *          WHERE id=$1 AND state='activo'. `qty_asignada` is preserved as
 *          history; the released amount is `qty_asignada - qty_entregada`.
 *       4. Release al snapshot: la qty que salio del reservado vuelve al
 *          libre (semantica legacy "stock queda logicamente liberado").
 *       5. INSERT asig_ttl_log (asig_id, fired_at=NOW(), expired_at=NOW(),
 *          previous_state='activo'). UNIQUE (asig_id, expired_at) =>
 *          si colisiona, skip silencioso (otra corrida ya audito).
 *
 * Idempotencia:
 *   - Row-level: WHERE state='activo' impide doble-expire.
 *   - Audit: UNIQUE (asig_id, expired_at) impide doble-log por el mismo tick.
 *   - Re-check dentro de tx: cutoff puede cambiar entre fetch y update.
 *
 * NO deploy productivo (R18/R24 regla): la ruta interna queda disponible
 * solo para ejecucion controlada con PostgreSQL; el scheduler/cron no se
 * activa en produccion hasta el cutover aprobado.
 */

export interface AsigTtlTickOptions {
  /** Default 60. Inyectable para tests. */
  readonly ttlDays?: number;
  /** Default 200. Batch size por tick. */
  readonly limit?: number;
  /** Default new Date(). Inyectable para tests (clock controlado). */
  readonly now?: Date;
  /** Si true, NO ejecuta UPDATE ni libera stock. Util para rehearsal. */
  readonly dryRun?: boolean;
}

export interface ExpiredAsigLine {
  readonly asigId: string;
  readonly pedidoId: string;
  readonly pedidoLineaId: string;
  readonly sku: string;
  readonly deposito: string;
  readonly qty: number;
  readonly asigAt: string;
  readonly expiredAt: string;
}

export interface AsigTtlTickResult {
  readonly scanned: number;
  readonly expired: ReadonlyArray<ExpiredAsigLine>;
  readonly skippedAlreadyLogged: number;
  readonly errors: ReadonlyArray<{ asigId: string; message: string }>;
}

export interface AsigTtlWorkerDeps {
  readonly db: Kysely<DatabaseR14>;
  readonly stockRepo: StockRepository;
  readonly log?: (msg: string, extra?: Record<string, unknown>) => void;
}

export function createAsigTtlWorker(deps: AsigTtlWorkerDeps) {
  const { db, stockRepo } = deps;
  const log = deps.log ?? (() => {});

  async function tick(opts: AsigTtlTickOptions = {}): Promise<AsigTtlTickResult> {
    const now = opts.now ?? new Date();
    const ttlDays = opts.ttlDays ?? TTL_DAYS;
    const limit = opts.limit ?? 200;
    const cutoff = new Date(now.getTime() - ttlDays * 24 * 60 * 60 * 1000);
    const dryRun = Boolean(opts.dryRun);

    // Scan candidatas (SIN FOR UPDATE: el lock se toma dentro de la tx por fila).
    const candidates = await db
      .selectFrom('stock_asignado')
      .select([
        'id',
        'pedido_id',
        'pedido_linea_id',
        'sku',
        'deposito',
        'qty_asignada',
        'qty_entregada',
        'assigned_at',
        'released_at',
        'state',
      ])
      .where('state', '=', 'activo')
      .where('released_at', 'is', null)
      .where('assigned_at', '<=', sql<Date>`${cutoff.toISOString()}::timestamptz`)
      .orderBy('assigned_at', 'asc')
      .limit(limit)
      .execute();

    const expired: ExpiredAsigLine[] = [];
    const errors: Array<{ asigId: string; message: string }> = [];
    let skippedAlreadyLogged = 0;

    for (const row of candidates) {
      const asigAtDate = row.assigned_at instanceof Date
        ? row.assigned_at
        : new Date(row.assigned_at as unknown as string);
      const linea: AsigLineaTtl = { asig_at: asigAtDate, state: 'activo' };
      // Primera verificacion fuera de la tx (acelera happy path).
      if (!shouldExpire(linea, now)) continue;

      if (dryRun) {
        expired.push({
          asigId: row.id,
          pedidoId: row.pedido_id,
          pedidoLineaId: row.pedido_linea_id,
          sku: row.sku,
          deposito: row.deposito,
          qty: Math.max(0, row.qty_asignada - row.qty_entregada),
          asigAt: asigAtDate.toISOString(),
          expiredAt: now.toISOString(),
        });
        continue;
      }

      try {
        const result = await db.transaction().execute(async (trx) => {
          // Re-fetch con FOR UPDATE: pin la fila contra release/double-expire.
          const fresh = await trx
            .selectFrom('stock_asignado')
            .select([
              'id',
              'pedido_id',
              'pedido_linea_id',
              'sku',
              'deposito',
              'qty_asignada',
              'qty_entregada',
              'assigned_at',
              'released_at',
              'state',
            ])
            .where('id', '=', row.id)
            .forUpdate()
            .executeTakeFirst();

          if (!fresh) return { expired: false, alreadyLogged: false };
          if (fresh.state !== 'activo' || fresh.released_at) {
            // Otro tick o admin release gano la carrera.
            return { expired: false, alreadyLogged: false };
          }

          const freshAsigAt = fresh.assigned_at instanceof Date
            ? fresh.assigned_at
            : new Date(fresh.assigned_at as unknown as string);
          const freshLinea: AsigLineaTtl = { asig_at: freshAsigAt, state: 'activo' };
          if (!shouldExpire(freshLinea, now)) {
            return { expired: false, alreadyLogged: false };
          }

          const qtyPendiente = Math.max(0, fresh.qty_asignada - fresh.qty_entregada);

          // UPDATE stock_asignado: state='expired', expired_at=NOW().
          // Preservamos qty_asignada y qty_entregada (historial reparto);
          // state es la fuente de verdad para dejar de reservar.
          await trx
            .updateTable('stock_asignado')
            .set({
              state: 'expired',
              expired_at: now.toISOString(),
            })
            .where('id', '=', row.id)
            .where('state', '=', 'activo')
            .execute();

          // Release al snapshot: qty que quedaba reservada vuelve al libre.
          // Si qty_entregada > 0, esa parte ya se commiteo via reparto, no
          // la soltamos.
          if (qtyPendiente > 0) {
            try {
              await stockRepo.release(fresh.sku, fresh.deposito, qtyPendiente, trx);
            } catch (e) {
              // La liberacion y el cambio de estado deben ser atomicos. Si el
              // snapshot no puede liberar, dejamos que la tx haga rollback y
              // el siguiente tick reintente; nunca dejamos un estado expirado
              // con stock reservado sin reconciliar.
              log('asig-ttl release_error', {
                asigId: row.id,
                sku: fresh.sku,
                deposito: fresh.deposito,
                qtyPendiente,
                error: e instanceof Error ? e.message : String(e),
              });
              throw e;
            }
          }

          // Audit log: ON CONFLICT evita abortar la transaccion si un retry
          // encuentra el mismo par (asig_id, expired_at).
          const inserted = await trx
            .insertInto('asig_ttl_log')
            .values({
              asig_id: row.id,
              expired_at: now.toISOString(),
              previous_state: 'activo',
            })
            .onConflict((oc) => oc.columns(['asig_id', 'expired_at']).doNothing())
            .executeTakeFirst();
          const alreadyLogged = Number(inserted?.numInsertedOrUpdatedRows ?? 0) === 0;
          return { expired: true, alreadyLogged };
        });

        if (result.expired) {
          if (result.alreadyLogged) {
            skippedAlreadyLogged += 1;
          } else {
            expired.push({
              asigId: row.id,
              pedidoId: row.pedido_id,
              pedidoLineaId: row.pedido_linea_id,
              sku: row.sku,
              deposito: row.deposito,
              qty: Math.max(0, row.qty_asignada - row.qty_entregada),
              asigAt: asigAtDate.toISOString(),
              expiredAt: now.toISOString(),
            });
          }
        }
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        errors.push({ asigId: row.id, message });
        log('asig-ttl error', { asigId: row.id, message });
      }
    }

    log('asig-ttl tick done', {
      scanned: candidates.length,
      expired: expired.length,
      skippedAlreadyLogged,
      errors: errors.length,
      cutoff: cutoff.toISOString(),
      ttlDays,
      dryRun,
    });

    return {
      scanned: candidates.length,
      expired,
      skippedAlreadyLogged,
      errors,
    };
  }

  return { tick };
}

export type AsigTtlWorker = ReturnType<typeof createAsigTtlWorker>;
export { RESERVA_TTL_DAYS, TTL_DAYS };
