import type { Kysely } from 'kysely';
import type { Database } from '@shimano/db';
import {
  FIXTURE_TARGETS,
  FIXTURE_TARGET_ALTAS,
  TargetSchema,
  TargetQuerySchema,
  TargetUpsertSchema,
  TargetAltasSchema,
  TargetAltasUpsertSchema,
  isTargetEmpty,
  targetLegacyDocId,
  type Target,
  type TargetQuery,
  type TargetListResponse,
  type TargetUpsert,
  type TargetAltas,
  type TargetAltasUpsert,
} from '@shimano/shared';

export interface TargetsRepoDeps {
  readonly db?: Kysely<Database>;
}

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === 'string' ? Number(v) : (v as number);
  return Number.isFinite(n) ? n : null;
}
function num(v: unknown): number {
  if (v === null || v === undefined) return 0;
  const n = typeof v === 'string' ? Number(v) : (v as number);
  return Number.isFinite(n) ? n : 0;
}

export function createTargetsRepository(deps: TargetsRepoDeps = {}) {
  const { db } = deps;

  return {
    async listTargets(rawQuery: unknown): Promise<TargetListResponse> {
      const query: TargetQuery = TargetQuerySchema.parse(rawQuery);

      if (!db) {
        let items = [...FIXTURE_TARGETS];
        if (query.vendedorId !== undefined)
          items = items.filter((t) => t.vendedorId === query.vendedorId);
        if (query.year !== undefined) items = items.filter((t) => t.year === query.year);
        if (query.month !== undefined) items = items.filter((t) => t.month === query.month);
        const sorted = items.sort((a, b) => {
          if (a.year !== b.year) return b.year - a.year;
          if (a.month !== b.month) return b.month - a.month;
          return a.vendedorId.localeCompare(b.vendedorId);
        });
        const page = sorted.slice(query.offset, query.offset + query.limit);
        return {
          data: page,
          total: items.length,
          limit: query.limit,
          offset: query.offset,
        };
      }

      let qb = db.selectFrom('targets').selectAll();
      let countQb = db.selectFrom('targets').select((eb) => eb.fn.countAll<number>().as('n'));
      if (query.vendedorId !== undefined) {
        qb = qb.where('vendedor_id', '=', query.vendedorId);
        countQb = countQb.where('vendedor_id', '=', query.vendedorId);
      }
      if (query.year !== undefined) {
        qb = qb.where('year', '=', query.year);
        countQb = countQb.where('year', '=', query.year);
      }
      if (query.month !== undefined) {
        qb = qb.where('month', '=', query.month);
        countQb = countQb.where('month', '=', query.month);
      }
      const rows = await qb
        .orderBy('year', 'desc')
        .orderBy('month', 'desc')
        .orderBy('vendedor_id', 'asc')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      const countRow = await countQb.executeTakeFirst();
      return {
        data: rows.map((r) =>
          TargetSchema.parse({
            vendedorId: r.vendedor_id,
            year: Number(r.year),
            month: Number(r.month),
            targetArs: num(r.target_ars),
            targetByFamily: {
              REEL: numOrNull(r.target_reel),
              CANAS: numOrNull(r.target_canas),
              LINEAS: numOrNull(r.target_lineas),
            },
            targetVisitas: r.target_visitas === null ? null : Number(r.target_visitas),
            updatedBy: r.updated_by,
            updatedByEmail: r.updated_by_email,
            legacyDocId: r.legacy_doc_id,
          }),
        ),
        total: Number(countRow?.n ?? 0),
        limit: query.limit,
        offset: query.offset,
      };
    },

    async getByVendedorYearMonth(
      vendedorId: string,
      year: number,
      month: number,
    ): Promise<Target | null> {
      if (!vendedorId || !Number.isInteger(year) || !Number.isInteger(month)) return null;
      if (!db) {
        const found = FIXTURE_TARGETS.find(
          (t) => t.vendedorId === vendedorId && t.year === year && t.month === month,
        );
        return found ?? null;
      }
      const r = await db
        .selectFrom('targets')
        .selectAll()
        .where('vendedor_id', '=', vendedorId)
        .where('year', '=', year)
        .where('month', '=', month)
        .executeTakeFirst();
      if (!r) return null;
      return TargetSchema.parse({
        vendedorId: r.vendedor_id,
        year: Number(r.year),
        month: Number(r.month),
        targetArs: num(r.target_ars),
        targetByFamily: {
          REEL: numOrNull(r.target_reel),
          CANAS: numOrNull(r.target_canas),
          LINEAS: numOrNull(r.target_lineas),
        },
        targetVisitas: r.target_visitas === null ? null : Number(r.target_visitas),
        updatedBy: r.updated_by,
        updatedByEmail: r.updated_by_email,
        legacyDocId: r.legacy_doc_id,
      });
    },

    /**
     * Upsert con regla v1335: si upsert es vacio (todas las familias +
     * visitas null) → delete. Devuelve null en ese caso.
     *
     * targetArs se deriva en el schema (TargetUpsert).
     */
    async upsertTarget(vendedorId: string, raw: unknown): Promise<Target | null> {
      const payload: TargetUpsert = TargetUpsertSchema.parse(raw);
      const legacyId = targetLegacyDocId(vendedorId, payload.year, payload.month);

      if (isTargetEmpty(payload)) {
        if (!db) return null;
        await db
          .deleteFrom('targets')
          .where('vendedor_id', '=', vendedorId)
          .where('year', '=', payload.year)
          .where('month', '=', payload.month)
          .execute();
        return null;
      }

      if (!db) {
        return TargetSchema.parse({
          vendedorId,
          year: payload.year,
          month: payload.month,
          targetArs: payload.targetArs,
          targetByFamily: payload.targetByFamily,
          targetVisitas: payload.targetVisitas,
          updatedBy: payload.updatedBy,
          updatedByEmail: payload.updatedByEmail,
          legacyDocId: legacyId,
        });
      }

      await db
        .insertInto('targets')
        .values({
          vendedor_id: vendedorId,
          year: payload.year,
          month: payload.month,
          target_ars: payload.targetArs,
          target_reel: payload.targetByFamily.REEL,
          target_canas: payload.targetByFamily.CANAS,
          target_lineas: payload.targetByFamily.LINEAS,
          target_visitas: payload.targetVisitas,
          updated_by: payload.updatedBy,
          updated_by_email: payload.updatedByEmail,
          legacy_doc_id: legacyId,
        })
        .onConflict((oc) =>
          oc.columns(['vendedor_id', 'year', 'month']).doUpdateSet({
            target_ars: payload.targetArs,
            target_reel: payload.targetByFamily.REEL,
            target_canas: payload.targetByFamily.CANAS,
            target_lineas: payload.targetByFamily.LINEAS,
            target_visitas: payload.targetVisitas,
            updated_by: payload.updatedBy,
            updated_by_email: payload.updatedByEmail,
            legacy_doc_id: legacyId,
          }),
        )
        .execute();

      return this.getByVendedorYearMonth(vendedorId, payload.year, payload.month);
    },

    /**
     * Devuelve suma acumulada de targets ARS entre month=0..through (inclusive).
     * Equivalente a getCumulativeTargetArs en legacy.
     */
    async getCumulative(
      vendedorId: string,
      year: number,
      throughMonth: number,
    ): Promise<{ sum: number; monthsAssigned: number; monthsMissing: number }> {
      const q = await this.listTargets({ vendedorId, year, limit: 200 });
      let sum = 0;
      let assigned = 0;
      let missing = 0;
      for (let m = 0; m <= throughMonth; m++) {
        const row = q.data.find((t) => t.month === m);
        if (row) {
          sum += row.targetArs;
          assigned++;
        } else {
          missing++;
        }
      }
      return { sum, monthsAssigned: assigned, monthsMissing: missing };
    },

    // ----------- Target Altas -----------
    async getTargetAltas(
      vendedorId: string,
      year: number,
      month: number,
    ): Promise<TargetAltas | null> {
      if (!vendedorId) return null;
      if (!db) {
        const found = FIXTURE_TARGET_ALTAS.find(
          (t) => t.vendedorId === vendedorId && t.year === year && t.month === month,
        );
        return found ?? null;
      }
      const r = await db
        .selectFrom('target_altas')
        .selectAll()
        .where('vendedor_id', '=', vendedorId)
        .where('year', '=', year)
        .where('month', '=', month)
        .executeTakeFirst();
      if (!r) return null;
      return TargetAltasSchema.parse({
        vendedorId: r.vendedor_id,
        year: Number(r.year),
        month: Number(r.month),
        altaIds: r.alta_ids,
        updatedBy: r.updated_by,
      });
    },

    async upsertTargetAltas(vendedorId: string, raw: unknown): Promise<TargetAltas> {
      const payload: TargetAltasUpsert = TargetAltasUpsertSchema.parse(raw);
      const result = TargetAltasSchema.parse({
        vendedorId,
        year: payload.year,
        month: payload.month,
        altaIds: payload.altaIds,
        updatedBy: payload.updatedBy,
      });
      if (!db) {
        return result;
      }
      await db
        .insertInto('target_altas')
        .values({
          vendedor_id: vendedorId,
          year: payload.year,
          month: payload.month,
          alta_ids: payload.altaIds,
          updated_by: payload.updatedBy,
        })
        .onConflict((oc) =>
          oc.columns(['vendedor_id', 'year', 'month']).doUpdateSet({
            alta_ids: payload.altaIds,
            updated_by: payload.updatedBy,
          }),
        )
        .execute();
      return result;
    },
  };
}
