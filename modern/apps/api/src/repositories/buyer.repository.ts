import type { Kysely } from 'kysely';
import type { Database } from '@shimano/db';
import {
  FIXTURE_BUYER_STATS,
  BuyerQuerySchema,
  BuyerStatsSchema,
  BuyerUpsertSchema,
  type BuyerListItem,
  type BuyerListResponse,
  type BuyerQuery,
  type BuyerStats,
  type BuyerUpsert,
  type BuyerWindow,
  type BuyerWindowStats,
} from '@shimano/shared';

/**
 * R15 §9 Bloque C (1) — Repositorio Buyer.
 *
 * Patron:
 *   - Funciones puras sobre Kysely inyectado (optional).
 *   - Sin db => fixtures sinteticos (dev/test offline).
 *   - Validation en boundary: cada row parsea via Zod antes de salir.
 *
 * Autorizacion vive en el route handler (requireAuth + requireRole).
 * El write SOLO admin simula el CF server-side de legacy.
 */

export interface BuyerRepoDeps {
  readonly db?: Kysely<Database>;
}

function num(v: unknown): number {
  if (v === null || v === undefined) return 0;
  const n = typeof v === 'string' ? Number(v) : (v as number);
  return Number.isFinite(n) ? n : 0;
}

function dateIso(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'string') return v.slice(0, 10);
  return null;
}

function isoUtc(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'string') return v;
  return null;
}

function filterFixtures(query: BuyerQuery): readonly BuyerStats[] {
  return FIXTURE_BUYER_STATS.filter((s) => {
    if (query.provincia !== undefined && s.provincia !== query.provincia) return false;
    if (query.q !== undefined) {
      const needle = query.q.toLowerCase();
      const hay = `${s.cardCode} ${s.cardName ?? ''}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    if (query.minMonto24m !== undefined) {
      const w = s.windows.find((w) => w.windowMonths === 24);
      const monto = w ? w.montoTotal : 0;
      if (monto < query.minMonto24m) return false;
    }
    return true;
  });
}

function toListItem(s: BuyerStats): BuyerListItem {
  const w24 = s.windows.find((w) => w.windowMonths === 24);
  const w12 = s.windows.find((w) => w.windowMonths === 12);
  const wPick = w24 ?? w12 ?? s.windows[0];
  return {
    cardCode: s.cardCode,
    cardName: s.cardName,
    provincia: s.provincia,
    montoTotal24m: w24 ? w24.montoTotal : wPick?.montoTotal ?? 0,
    facturasCount24m: w24 ? w24.facturasCount : wPick?.facturasCount ?? 0,
    ultimaCompra: wPick?.ultimaCompra ?? null,
    diasDesdeUltima: wPick?.diasDesdeUltima ?? null,
  };
}

export function createBuyerRepository(deps: BuyerRepoDeps = {}) {
  const { db } = deps;

  return {
    /**
     * Lista buyers (vista corta). Ordena por montoTotal 24m DESC.
     */
    async listBuyers(rawQuery: unknown): Promise<BuyerListResponse> {
      const query = BuyerQuerySchema.parse(rawQuery);

      if (!db) {
        const all = filterFixtures(query);
        const sorted = [...all].sort((a, b) => {
          const wa = a.windows.find((w) => w.windowMonths === 24)?.montoTotal ?? 0;
          const wb = b.windows.find((w) => w.windowMonths === 24)?.montoTotal ?? 0;
          return wb - wa;
        });
        const page = sorted.slice(query.offset, query.offset + query.limit);
        return {
          data: page.map(toListItem),
          total: all.length,
          limit: query.limit,
          offset: query.offset,
        };
      }

      // DB: join header + window 24m para montoTotal/facturasCount/ultimaCompra.
      let qb = db
        .selectFrom('client_buyer_stats as h')
        .leftJoin(
          (eb) =>
            eb
              .selectFrom('client_buyer_stats_window')
              .where('window_months', '=', 24)
              .selectAll()
              .as('w'),
          (join) => join.onRef('w.card_code', '=', 'h.card_code'),
        )
        .select([
          'h.card_code as card_code',
          'h.card_name as card_name',
          'h.provincia as provincia',
          'w.monto_total as monto_total_24m',
          'w.facturas_count as facturas_count_24m',
          'w.ultima_compra as ultima_compra',
          'w.dias_desde_ultima as dias_desde_ultima',
        ]);

      if (query.provincia !== undefined) qb = qb.where('h.provincia', '=', query.provincia);
      if (query.q !== undefined) {
        const needle = `%${query.q}%`;
        qb = qb.where((eb) =>
          eb.or([
            eb('h.card_code', 'ilike', needle),
            eb('h.card_name', 'ilike', needle),
          ]),
        );
      }
      if (query.minMonto24m !== undefined) {
        qb = qb.where('w.monto_total', '>=', String(query.minMonto24m));
      }

      // total
      let countQb = db
        .selectFrom('client_buyer_stats as h')
        .leftJoin(
          (eb) =>
            eb
              .selectFrom('client_buyer_stats_window')
              .where('window_months', '=', 24)
              .selectAll()
              .as('w'),
          (join) => join.onRef('w.card_code', '=', 'h.card_code'),
        )
        .select((eb) => eb.fn.countAll<number>().as('n'));
      if (query.provincia !== undefined) countQb = countQb.where('h.provincia', '=', query.provincia);
      if (query.q !== undefined) {
        const needle = `%${query.q}%`;
        countQb = countQb.where((eb) =>
          eb.or([
            eb('h.card_code', 'ilike', needle),
            eb('h.card_name', 'ilike', needle),
          ]),
        );
      }
      if (query.minMonto24m !== undefined) {
        countQb = countQb.where('w.monto_total', '>=', String(query.minMonto24m));
      }

      const rows = await qb
        .orderBy('w.monto_total', 'desc')
        .orderBy('h.card_code', 'asc')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      const countRow = await countQb.executeTakeFirst();
      const total = Number(countRow?.n ?? 0);

      return {
        data: rows.map((r) => ({
          cardCode: String(r.card_code),
          cardName: r.card_name ?? null,
          provincia: r.provincia ?? null,
          montoTotal24m: num(r.monto_total_24m),
          facturasCount24m: Number(r.facturas_count_24m ?? 0),
          ultimaCompra: dateIso(r.ultima_compra),
          diasDesdeUltima: r.dias_desde_ultima === null ? null : Number(r.dias_desde_ultima),
        })),
        total,
        limit: query.limit,
        offset: query.offset,
      };
    },

    /**
     * Devuelve shape completo por cardCode (todas las ventanas + topSkus + topCategorias).
     * Null si no existe. Parsea via BuyerStatsSchema antes de salir.
     */
    async getBuyerByCardCode(cardCode: string): Promise<BuyerStats | null> {
      if (typeof cardCode !== 'string' || cardCode.length === 0 || cardCode.length > 64) {
        return null;
      }
      if (!db) {
        const found = FIXTURE_BUYER_STATS.find((s) => s.cardCode === cardCode);
        return found ?? null;
      }

      const header = await db
        .selectFrom('client_buyer_stats')
        .selectAll()
        .where('card_code', '=', cardCode)
        .executeTakeFirst();
      if (!header) return null;

      const winRows = await db
        .selectFrom('client_buyer_stats_window')
        .selectAll()
        .where('card_code', '=', cardCode)
        .orderBy('window_months', 'asc')
        .execute();

      const skuRows = await db
        .selectFrom('client_buyer_stats_top_sku')
        .selectAll()
        .where('card_code', '=', cardCode)
        .orderBy(['window_months', 'rank_pos'])
        .execute();
      const catRows = await db
        .selectFrom('client_buyer_stats_top_categoria')
        .selectAll()
        .where('card_code', '=', cardCode)
        .orderBy(['window_months', 'rank_pos'])
        .execute();

      const windows: BuyerWindowStats[] = winRows.map((w) => {
        const window = Number(w.window_months) as BuyerWindow;
        const topSkus = skuRows
          .filter((r) => Number(r.window_months) === window)
          .map((r) => ({
            sku: r.sku,
            nombre: r.nombre,
            qty: num(r.qty),
            monto: num(r.monto),
            pctMonto: num(r.pct_monto),
            categoria: r.categoria,
          }));
        const topCategorias = catRows
          .filter((r) => Number(r.window_months) === window)
          .map((r) => ({
            categoria: r.categoria,
            monto: num(r.monto),
            pctMonto: num(r.pct_monto),
          }));
        return {
          windowMonths: window,
          montoTotal: num(w.monto_total),
          montoBruto: num(w.monto_bruto),
          notasCreditoArs: num(w.notas_credito_ars),
          notasCreditoCount: Number(w.notas_credito_count),
          facturasCount: Number(w.facturas_count),
          montoPromedio: num(w.monto_promedio),
          primeraCompra: dateIso(w.primera_compra),
          ultimaCompra: dateIso(w.ultima_compra),
          frecuenciaDias: w.frecuencia_dias === null ? null : num(w.frecuencia_dias),
          facturasPorMes: num(w.facturas_por_mes),
          diasDesdeUltima: w.dias_desde_ultima === null ? null : Number(w.dias_desde_ultima),
          topSkus,
          topCategorias,
        };
      });

      return BuyerStatsSchema.parse({
        cardCode: header.card_code,
        cardName: header.card_name ?? null,
        provincia: header.provincia ?? null,
        localidad: header.localidad ?? null,
        direccion: header.direccion ?? null,
        lastRunAt: isoUtc(header.last_run_at),
        windows,
      });
    },

    /**
     * Replace completo (header + windows + top SKUs + top categorias).
     * Simula el CF nocturno: borra y re-escribe para evitar drift. Solo admin.
     */
    async upsertBuyer(raw: unknown): Promise<BuyerStats> {
      const payload: BuyerUpsert = BuyerUpsertSchema.parse(raw);
      if (!db) {
        // En fixtures devolvemos el payload parseado sin mutar.
        return payload;
      }
      await db.transaction().execute(async (trx) => {
        await trx
          .deleteFrom('client_buyer_stats_top_sku')
          .where('card_code', '=', payload.cardCode)
          .execute();
        await trx
          .deleteFrom('client_buyer_stats_top_categoria')
          .where('card_code', '=', payload.cardCode)
          .execute();
        await trx
          .deleteFrom('client_buyer_stats_window')
          .where('card_code', '=', payload.cardCode)
          .execute();

        await trx
          .insertInto('client_buyer_stats')
          .values({
            card_code: payload.cardCode,
            card_name: payload.cardName,
            provincia: payload.provincia,
            localidad: payload.localidad,
            direccion: payload.direccion,
            last_run_at: payload.lastRunAt,
          })
          .onConflict((oc) =>
            oc.column('card_code').doUpdateSet({
              card_name: payload.cardName,
              provincia: payload.provincia,
              localidad: payload.localidad,
              direccion: payload.direccion,
              last_run_at: payload.lastRunAt,
            }),
          )
          .execute();

        for (const w of payload.windows) {
          await trx
            .insertInto('client_buyer_stats_window')
            .values({
              card_code: payload.cardCode,
              window_months: w.windowMonths,
              monto_total: w.montoTotal,
              monto_bruto: w.montoBruto,
              notas_credito_ars: w.notasCreditoArs,
              notas_credito_count: w.notasCreditoCount,
              facturas_count: w.facturasCount,
              monto_promedio: w.montoPromedio,
              primera_compra: w.primeraCompra,
              ultima_compra: w.ultimaCompra,
              frecuencia_dias: w.frecuenciaDias,
              facturas_por_mes: w.facturasPorMes,
              dias_desde_ultima: w.diasDesdeUltima,
            })
            .execute();

          for (let i = 0; i < w.topSkus.length; i++) {
            const s = w.topSkus[i]!;
            await trx
              .insertInto('client_buyer_stats_top_sku')
              .values({
                card_code: payload.cardCode,
                window_months: w.windowMonths,
                rank_pos: i + 1,
                sku: s.sku,
                nombre: s.nombre,
                qty: s.qty,
                monto: s.monto,
                pct_monto: s.pctMonto,
                categoria: s.categoria,
              })
              .execute();
          }

          for (let i = 0; i < w.topCategorias.length; i++) {
            const c = w.topCategorias[i]!;
            await trx
              .insertInto('client_buyer_stats_top_categoria')
              .values({
                card_code: payload.cardCode,
                window_months: w.windowMonths,
                rank_pos: i + 1,
                categoria: c.categoria,
                monto: c.monto,
                pct_monto: c.pctMonto,
              })
              .execute();
          }
        }
      });

      const re = await this.getBuyerByCardCode(payload.cardCode);
      if (!re) {
        throw new Error(`upsert ok pero readback null para ${payload.cardCode}`);
      }
      return re;
    },

    /**
     * Soft delete: elimina todas las filas del cliente (fixtures: no-op).
     */
    async deleteBuyer(cardCode: string): Promise<boolean> {
      if (typeof cardCode !== 'string' || cardCode.length === 0) return false;
      if (!db) {
        return FIXTURE_BUYER_STATS.some((s) => s.cardCode === cardCode);
      }
      const r = await db
        .deleteFrom('client_buyer_stats')
        .where('card_code', '=', cardCode)
        .executeTakeFirst();
      return r.numDeletedRows > 0n;
    },
  };
}
