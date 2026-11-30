import type { Kysely } from 'kysely';
import type { Database } from '@shimano/db';
import {
  FIXTURE_FORECAST_RUN,
  FIXTURE_FORECAST_SUBFAMILIAS,
  FIXTURE_FORECAST_CONFIG,
  ForecastQuerySchema,
  ForecastUploadSchema,
  ForecastSubfamiliaOutputSchema,
  ForecastRunSchema,
  type ForecastQuery,
  type ForecastListResponse,
  type ForecastListItem,
  type ForecastRun,
  type ForecastSubfamiliaOutput,
  type ForecastUpload,
  type ForecastConfigEntry,
  type ForecastConfigBucket,
} from '@shimano/shared';

export interface ForecastRepoDeps {
  readonly db?: Kysely<Database>;
}

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === 'string' ? Number(v) : (v as number);
  return Number.isFinite(n) ? n : null;
}
function dateIso(v: unknown): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'string') return v.slice(0, 10);
  throw new Error('invalid date');
}
function isoUtc(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'string') return v;
  throw new Error('invalid datetime');
}

export function createForecastRepository(deps: ForecastRepoDeps = {}) {
  const { db } = deps;

  return {
    async getCurrentRun(): Promise<ForecastRun | null> {
      if (!db) return FIXTURE_FORECAST_RUN;
      const r = await db
        .selectFrom('forecast_run')
        .selectAll()
        .where('is_current', '=', true)
        .executeTakeFirst();
      if (!r) return null;
      return ForecastRunSchema.parse({
        versionId: r.version_id,
        approach: r.approach,
        generatedAt: isoUtc(r.generated_at),
        isCurrent: r.is_current,
        wapeMedian: numOrNull(r.wape_median),
        nSubfamilias: Number(r.n_subfamilias),
        nWapeLt03: Number(r.n_wape_lt_03),
        nWapeLt05: Number(r.n_wape_lt_05),
      });
    },

    /**
     * Lista subfamilias de la corrida actual (o versionId si se indica).
     * Ordena por WAPE ascendente (mejor primero), consistente con la UX legacy
     * (src/domains/forecast.js _loadForecastOutput).
     */
    async listForecast(rawQuery: unknown): Promise<ForecastListResponse> {
      const query: ForecastQuery = ForecastQuerySchema.parse(rawQuery);

      if (!db) {
        let items = FIXTURE_FORECAST_SUBFAMILIAS.map((s) => ({
          subfamiliaSlug: s.subfamiliaSlug,
          subfamilia: s.subfamilia,
          approach: s.approach,
          wape: s.metrics.wape,
          horizon: s.config.horizon,
          nPoints: s.forecast.length,
        }));
        if (query.subfamilia !== undefined) {
          const needle = query.subfamilia.toLowerCase();
          items = items.filter(
            (i) =>
              i.subfamiliaSlug.toLowerCase().includes(needle) ||
              i.subfamilia.toLowerCase().includes(needle),
          );
        }
        if (query.minWape !== undefined) items = items.filter((i) => (i.wape ?? 999) >= query.minWape!);
        if (query.maxWape !== undefined) items = items.filter((i) => (i.wape ?? 999) <= query.maxWape!);
        const sorted = [...items].sort((a, b) => (a.wape ?? 999) - (b.wape ?? 999));
        const page = sorted.slice(query.offset, query.offset + query.limit);
        return {
          data: page,
          total: items.length,
          limit: query.limit,
          offset: query.offset,
          run: FIXTURE_FORECAST_RUN,
        };
      }

      const versionId =
        query.versionId ??
        (
          await db
            .selectFrom('forecast_run')
            .select('version_id')
            .where('is_current', '=', true)
            .executeTakeFirst()
        )?.version_id ??
        null;

      if (!versionId) {
        return { data: [], total: 0, limit: query.limit, offset: query.offset, run: null };
      }

      let qb = db
        .selectFrom('forecast_subfamilia_output as s')
        .leftJoin(
          (eb) =>
            eb
              .selectFrom('forecast_point')
              .select(['version_id', 'subfamilia_slug', eb.fn.countAll<number>().as('n_points')])
              .groupBy(['version_id', 'subfamilia_slug'])
              .as('p'),
          (join) =>
            join
              .onRef('p.version_id', '=', 's.version_id')
              .onRef('p.subfamilia_slug', '=', 's.subfamilia_slug'),
        )
        .select([
          's.subfamilia_slug as subfamilia_slug',
          's.subfamilia as subfamilia',
          's.approach as approach',
          's.wape as wape',
          's.horizon as horizon',
          'p.n_points as n_points',
        ])
        .where('s.version_id', '=', versionId);
      let countQb = db
        .selectFrom('forecast_subfamilia_output as s')
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .where('s.version_id', '=', versionId);
      if (query.subfamilia !== undefined) {
        const needle = `%${query.subfamilia}%`;
        qb = qb.where((eb) => eb.or([
          eb('s.subfamilia_slug', 'ilike', needle),
          eb('s.subfamilia', 'ilike', needle),
        ]));
        countQb = countQb.where((eb) => eb.or([
          eb('s.subfamilia_slug', 'ilike', needle),
          eb('s.subfamilia', 'ilike', needle),
        ]));
      }
      if (query.minWape !== undefined) {
        qb = qb.where('s.wape', '>=', String(query.minWape));
        countQb = countQb.where('s.wape', '>=', String(query.minWape));
      }
      if (query.maxWape !== undefined) {
        qb = qb.where('s.wape', '<=', String(query.maxWape));
        countQb = countQb.where('s.wape', '<=', String(query.maxWape));
      }
      const rows = await qb
        .orderBy('s.wape', 'asc')
        .orderBy('s.subfamilia_slug', 'asc')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      const countRow = await countQb.executeTakeFirst();

      const run = await this.getCurrentRun();
      const items: ForecastListItem[] = rows.map((r) => ({
        subfamiliaSlug: String(r.subfamilia_slug),
        subfamilia: String(r.subfamilia),
        approach: String(r.approach),
        wape: numOrNull(r.wape),
        horizon: Number(r.horizon),
        nPoints: Number(r.n_points ?? 0),
      }));
      return {
        data: items,
        total: Number(countRow?.n ?? 0),
        limit: query.limit,
        offset: query.offset,
        run,
      };
    },

    async getForecastBySubfamilia(slug: string): Promise<ForecastSubfamiliaOutput | null> {
      if (typeof slug !== 'string' || slug.length === 0 || slug.length > 128) return null;
      if (!db) {
        const found = FIXTURE_FORECAST_SUBFAMILIAS.find((s) => s.subfamiliaSlug === slug);
        return found ?? null;
      }
      const run = await this.getCurrentRun();
      if (!run) return null;

      const head = await db
        .selectFrom('forecast_subfamilia_output')
        .selectAll()
        .where('version_id', '=', run.versionId)
        .where('subfamilia_slug', '=', slug)
        .executeTakeFirst();
      if (!head) return null;
      const pts = await db
        .selectFrom('forecast_point')
        .selectAll()
        .where('version_id', '=', run.versionId)
        .where('subfamilia_slug', '=', slug)
        .orderBy('ds', 'asc')
        .execute();

      return ForecastSubfamiliaOutputSchema.parse({
        subfamiliaSlug: head.subfamilia_slug,
        subfamilia: head.subfamilia,
        approach: head.approach,
        metrics: {
          wape: numOrNull(head.wape),
          bias: numOrNull(head.bias),
          mae: numOrNull(head.mae),
          nObs: Number(head.n_obs),
        },
        config: {
          horizon: Number(head.horizon),
          backtestH: head.backtest_h === null ? null : Number(head.backtest_h),
          backtestWindows:
            head.backtest_windows === null ? null : Number(head.backtest_windows),
        },
        forecast: pts.map((p) => ({
          ds: dateIso(p.ds),
          h: Number(p.h),
          yHat: Number(p.y_hat),
          piLo: p.pi_lo === null ? null : Number(p.pi_lo),
          piHi: p.pi_hi === null ? null : Number(p.pi_hi),
          model: p.model,
          alpha: numOrNull(p.alpha),
        })),
      });
    },

    /**
     * Replace completo de una corrida. Transaccional. Marca is_current=true
     * tras limpiar las corridas previas (unique partial index garantiza <=1).
     */
    async uploadForecast(raw: unknown): Promise<ForecastRun> {
      const payload: ForecastUpload = ForecastUploadSchema.parse(raw);
      if (!db) {
        return payload.run;
      }
      await db.transaction().execute(async (trx) => {
        // Si ya existe una fila con este versionId, hace replace; caso
        // contrario crea nueva. Para simplicidad, si is_current=true en
        // payload se baja el flag al resto.
        if (payload.run.isCurrent) {
          await trx.updateTable('forecast_run').set({ is_current: false }).execute();
        }

        await trx
          .insertInto('forecast_run')
          .values({
            version_id: payload.run.versionId,
            approach: payload.run.approach,
            generated_at: payload.run.generatedAt,
            is_current: payload.run.isCurrent,
            wape_median: payload.run.wapeMedian,
            n_subfamilias: payload.run.nSubfamilias,
            n_wape_lt_03: payload.run.nWapeLt03,
            n_wape_lt_05: payload.run.nWapeLt05,
          })
          .onConflict((oc) =>
            oc.column('version_id').doUpdateSet({
              approach: payload.run.approach,
              generated_at: payload.run.generatedAt,
              is_current: payload.run.isCurrent,
              wape_median: payload.run.wapeMedian,
              n_subfamilias: payload.run.nSubfamilias,
              n_wape_lt_03: payload.run.nWapeLt03,
              n_wape_lt_05: payload.run.nWapeLt05,
            }),
          )
          .execute();

        // Replace subfamilias + puntos del version_id.
        await trx
          .deleteFrom('forecast_point')
          .where('version_id', '=', payload.run.versionId)
          .execute();
        await trx
          .deleteFrom('forecast_subfamilia_output')
          .where('version_id', '=', payload.run.versionId)
          .execute();

        for (const s of payload.subfamilias) {
          await trx
            .insertInto('forecast_subfamilia_output')
            .values({
              version_id: payload.run.versionId,
              subfamilia_slug: s.subfamiliaSlug,
              subfamilia: s.subfamilia,
              wape: s.metrics.wape,
              bias: s.metrics.bias,
              mae: s.metrics.mae,
              n_obs: s.metrics.nObs,
              horizon: s.config.horizon,
              backtest_h: s.config.backtestH,
              backtest_windows: s.config.backtestWindows,
              approach: s.approach,
            })
            .execute();
          for (const p of s.forecast) {
            await trx
              .insertInto('forecast_point')
              .values({
                version_id: payload.run.versionId,
                subfamilia_slug: s.subfamiliaSlug,
                ds: p.ds,
                h: p.h,
                y_hat: p.yHat,
                pi_lo: p.piLo,
                pi_hi: p.piHi,
                model: p.model,
                alpha: p.alpha,
              })
              .execute();
          }
        }
      });

      const re = await this.getCurrentRun();
      return re ?? payload.run;
    },

    async listConfig(bucket: ForecastConfigBucket): Promise<readonly ForecastConfigEntry[]> {
      if (!db) {
        return FIXTURE_FORECAST_CONFIG.filter((c) => c.bucket === bucket);
      }
      const rows = await db
        .selectFrom('forecast_config')
        .selectAll()
        .where('bucket', '=', bucket)
        .orderBy('key', 'asc')
        .execute();
      return rows.map((r) => ({
        bucket: r.bucket,
        key: r.key,
        valueNumeric: numOrNull(r.value_numeric),
        valueBoolean: r.value_boolean,
        valueText: r.value_text,
        updatedBy: r.updated_by,
      }));
    },
  };
}
