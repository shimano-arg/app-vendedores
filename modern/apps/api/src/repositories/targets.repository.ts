import type { Kysely } from 'kysely';
import type { Database } from '@shimano/db';
import {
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

/**
 * R24 P9 — Targets repository. PG-only.
 *
 * Fallback a FIXTURE_TARGETS / FIXTURE_TARGET_ALTAS removido: la fuente
 * de verdad son las tablas `targets` + `target_altas` (migrations 017/025).
 * seed-dev-full.ts puebla 10 vendedores x 24 meses = 240 targets.
 *
 * Si `db` es undefined al momento de usar el repo, tira `Error('db required for targets')`.
 */
export interface TargetsRepoDeps {
  readonly db?: Kysely<Database>;
}

function requireDb(db: Kysely<Database> | undefined): Kysely<Database> {
  if (!db) throw new Error('db required for targets');
  return db;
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
      const d = requireDb(db);

      let qb = d.selectFrom('targets').selectAll();
      let countQb = d.selectFrom('targets').select((eb) => eb.fn.countAll<number>().as('n'));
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
      const d = requireDb(db);
      const r = await d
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

      const d = requireDb(db);

      if (isTargetEmpty(payload)) {
        await d
          .deleteFrom('targets')
          .where('vendedor_id', '=', vendedorId)
          .where('year', '=', payload.year)
          .where('month', '=', payload.month)
          .execute();
        return null;
      }

      await d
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
      const d = requireDb(db);
      const r = await d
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
      const d = requireDb(db);
      await d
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
