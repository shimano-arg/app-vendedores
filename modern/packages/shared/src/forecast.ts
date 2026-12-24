import { z } from 'zod';

/**
 * R15 §9 Bloque C (2) — Forecast.
 *
 * Equivalente conceptual a Firestore forecast_output/{slug} +
 * forecast_output_meta/current + forecast_config/{bucket} (ver
 * firestore.rules 874-888; publisher scripts/forecast/v3/*.py).
 *
 * El pipeline Python es externo y fuera de scope R15. Estos schemas
 * describen el contrato de LECTURA del modern + upload (replace) de
 * una corrida por admin.
 */

const SLUG_RX = /^[a-z0-9][a-z0-9-]{0,127}$/;
const DATE_RX = /^\d{4}-\d{2}-\d{2}$/;

export const ForecastPointSchema = z
  .object({
    ds: z.string().regex(DATE_RX, 'ds debe ser YYYY-MM-DD'),
    h: z.number().int().min(1).max(24),
    yHat: z.number().int().nonnegative(),
    piLo: z.number().int().nonnegative().nullable(),
    piHi: z.number().int().nonnegative().nullable(),
    model: z.string().min(1).max(64),
    alpha: z.number().finite().min(0).max(1).nullable(),
  })
  .superRefine((data, ctx) => {
    if (data.piLo !== null && data.piHi !== null && data.piLo > data.piHi) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['piLo'],
        message: 'piLo debe ser <= piHi',
      });
    }
  });
export type ForecastPoint = z.infer<typeof ForecastPointSchema>;

export const ForecastMetricsSchema = z.object({
  wape: z.number().finite().nonnegative().nullable(),
  bias: z.number().finite().nullable(),
  mae: z.number().finite().nonnegative().nullable(),
  nObs: z.number().int().nonnegative(),
});
export type ForecastMetrics = z.infer<typeof ForecastMetricsSchema>;

export const ForecastConfigSchema = z.object({
  horizon: z.number().int().min(1).max(24),
  backtestH: z.number().int().min(1).max(24).nullable(),
  backtestWindows: z.number().int().min(1).max(24).nullable(),
});
export type ForecastConfig = z.infer<typeof ForecastConfigSchema>;

export const ForecastSubfamiliaOutputSchema = z
  .object({
    subfamiliaSlug: z.string().regex(SLUG_RX, 'subfamiliaSlug slug invalido'),
    subfamilia: z.string().min(1).max(128),
    approach: z.string().min(1).max(128),
    metrics: ForecastMetricsSchema,
    config: ForecastConfigSchema,
    forecast: z.array(ForecastPointSchema).min(1).max(240),
  })
  .superRefine((data, ctx) => {
    // h debe estar en [1, horizon].
    for (const p of data.forecast) {
      if (p.h > data.config.horizon) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['forecast'],
          message: `punto con h=${p.h} supera horizon=${data.config.horizon}`,
        });
      }
    }
    // ds unicos.
    const seen = new Set<string>();
    for (const p of data.forecast) {
      if (seen.has(p.ds)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['forecast'],
          message: `ds duplicado: ${p.ds}`,
        });
      }
      seen.add(p.ds);
    }
  });
export type ForecastSubfamiliaOutput = z.infer<typeof ForecastSubfamiliaOutputSchema>;

export const ForecastRunSchema = z.object({
  versionId: z.string().min(1).max(128),
  approach: z.string().min(1).max(128),
  generatedAt: z.string().datetime(),
  isCurrent: z.boolean(),
  wapeMedian: z.number().finite().nonnegative().nullable(),
  nSubfamilias: z.number().int().nonnegative(),
  nWapeLt03: z.number().int().nonnegative(),
  nWapeLt05: z.number().int().nonnegative(),
});
export type ForecastRun = z.infer<typeof ForecastRunSchema>;

export const ForecastQuerySchema = z.object({
  subfamilia: z.string().min(1).max(128).optional(),
  versionId: z.string().min(1).max(128).optional(),
  minWape: z.coerce.number().finite().nonnegative().optional(),
  maxWape: z.coerce.number().finite().nonnegative().optional(),
  limit: z.coerce.number().int().positive().max(200).default(50),
  offset: z.coerce.number().int().nonnegative().default(0),
});
export type ForecastQuery = z.infer<typeof ForecastQuerySchema>;

export const ForecastListItemSchema = z.object({
  subfamiliaSlug: z.string(),
  subfamilia: z.string(),
  approach: z.string(),
  wape: z.number().finite().nonnegative().nullable(),
  horizon: z.number().int().min(1).max(24),
  nPoints: z.number().int().nonnegative(),
});
export type ForecastListItem = z.infer<typeof ForecastListItemSchema>;

export const ForecastListResponseSchema = z.object({
  data: z.array(ForecastListItemSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  run: ForecastRunSchema.nullable(),
});
export type ForecastListResponse = z.infer<typeof ForecastListResponseSchema>;

/**
 * Upload (replace) de una corrida completa. El writer legacy es el
 * pipeline Python; en modern lo exponemos como POST /forecast para
 * admin. La escritura es transaccional: REPLACE run + subfamilias +
 * puntos.
 */
export const ForecastUploadSchema = z
  .object({
    run: ForecastRunSchema,
    subfamilias: z.array(ForecastSubfamiliaOutputSchema).min(1).max(500),
  })
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    for (const s of data.subfamilias) {
      if (seen.has(s.subfamiliaSlug)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['subfamilias'],
          message: `subfamiliaSlug duplicado: ${s.subfamiliaSlug}`,
        });
      }
      seen.add(s.subfamiliaSlug);
    }
    if (data.run.nSubfamilias !== data.subfamilias.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['run', 'nSubfamilias'],
        message: `run.nSubfamilias (${data.run.nSubfamilias}) debe coincidir con subfamilias.length (${data.subfamilias.length})`,
      });
    }
  });
export type ForecastUpload = z.infer<typeof ForecastUploadSchema>;

// Config bucket (multipliers + discontinued_skus).
export const ForecastConfigBucketEnum = z.enum(['multipliers', 'discontinued_skus']);
export type ForecastConfigBucket = z.infer<typeof ForecastConfigBucketEnum>;

export const ForecastConfigEntrySchema = z
  .object({
    bucket: ForecastConfigBucketEnum,
    key: z.string().min(1).max(128),
    valueNumeric: z.number().finite().nullable(),
    valueBoolean: z.boolean().nullable(),
    valueText: z.string().min(1).max(256).nullable(),
    updatedBy: z.string().min(1).max(128).nullable(),
  })
  .superRefine((data, ctx) => {
    const n = [data.valueNumeric, data.valueBoolean, data.valueText].filter(
      (v) => v !== null,
    ).length;
    if (n === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['valueNumeric'],
        message: 'alguno de valueNumeric / valueBoolean / valueText debe estar presente',
      });
    }
    if (data.bucket === 'multipliers' && data.valueNumeric === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['valueNumeric'],
        message: 'bucket=multipliers requiere valueNumeric',
      });
    }
    if (data.bucket === 'discontinued_skus' && data.valueBoolean === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['valueBoolean'],
        message: 'bucket=discontinued_skus requiere valueBoolean',
      });
    }
  });
export type ForecastConfigEntry = z.infer<typeof ForecastConfigEntrySchema>;
