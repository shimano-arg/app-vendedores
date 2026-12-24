/**
 * Transform & upsert: forecast runs -> 3 tablas PG.
 *
 * Fan-out por run:
 *   1. forecast_run                 (1 fila per run, PK=version_id)
 *   2. forecast_subfamilia_output   (N filas per run)
 *   3. forecast_point               (M filas per subfamilia)
 *
 * forecast_config va aparte (archivo separado o via otro transformer)
 * porque su shape es diferente (bucket/key/value).
 */

import { z } from 'zod';
import {
  forecastRunFsSchema,
  forecastConfigFsSchema,
  type ForecastRunFs,
  type ForecastConfigFs,
} from '../zod-schemas.js';
import { checksumRecords } from '../checksum.js';
import { QuarantineBucket } from '../quarantine.js';

export interface ForecastRunPg {
  version_id: string;
  approach: string;
  generated_at: string; // ISO
  is_current: boolean;
  wape_median: number | null;
  n_subfamilias: number;
  n_wape_lt_03: number;
  n_wape_lt_05: number;
  legacy_firestore_id: string;
  source_updated_at: string | null;
}

export interface ForecastSubfamiliaPg {
  version_id: string;
  subfamilia_slug: string;
  subfamilia: string;
  wape: number | null;
  bias: number | null;
  mae: number | null;
  n_obs: number;
  horizon: number;
  backtest_h: number | null;
  backtest_windows: number | null;
  approach: string;
}

export interface ForecastPointPg {
  version_id: string;
  subfamilia_slug: string;
  ds: string; // YYYY-MM-DD
  h: number;
  y_hat: number;
  pi_lo: number | null;
  pi_hi: number | null;
  model: string;
  alpha: number | null;
}

export interface ForecastConfigPg {
  bucket: 'multipliers' | 'discontinued_skus';
  key: string;
  value_numeric: number | null;
  value_boolean: boolean | null;
  value_text: string | null;
  updated_by: string | null;
}

export interface MigrateForecastWriter {
  upsertRuns(rows: ForecastRunPg[]): Promise<void>;
  upsertSubfamilias(rows: ForecastSubfamiliaPg[]): Promise<void>;
  upsertPoints(rows: ForecastPointPg[]): Promise<void>;
  upsertConfig(rows: ForecastConfigPg[]): Promise<void>;
}

export interface MigrateForecastResult {
  countInRuns: number;
  countInConfig: number;
  countOutRuns: number;
  countOutSubfamilias: number;
  countOutPoints: number;
  countOutConfig: number;
  skippedRunsCount: number;
  skippedConfigCount: number;
  checksumRunsIn: string;
  checksumRunsOut: string;
}

export function transformForecastRuns(
  records: unknown[],
  quarantine: QuarantineBucket,
  runId: string,
  sourceSystem: 'firestore' | 'fixtures' | 'emulator',
): {
  runs: ForecastRunPg[];
  subfamilias: ForecastSubfamiliaPg[];
  points: ForecastPointPg[];
  rawValidated: ForecastRunFs[];
} {
  const runs: ForecastRunPg[] = [];
  const subfamilias: ForecastSubfamiliaPg[] = [];
  const points: ForecastPointPg[] = [];
  const rawValidated: ForecastRunFs[] = [];

  // Invariant: solo 1 run con is_current=true. Si vienen varios,
  // gana el de generatedAt mas reciente; el resto se baja a false.
  const currents: ForecastRunFs[] = [];

  const parsedRecs: ForecastRunFs[] = [];
  for (const rec of records) {
    const parsed = forecastRunFsSchema.safeParse(rec);
    if (!parsed.success) {
      quarantine.push({
        runId,
        sourceSystem,
        entity: 'forecast_run',
        sourceDocId: readIdLike(rec, 'versionId'),
        reasonCode: 'zod_invalid',
        reasonDetail: flatZodErr(parsed.error),
        rawJson: rec,
      });
      continue;
    }
    parsedRecs.push(parsed.data);
    if (parsed.data.isCurrent) currents.push(parsed.data);
  }

  // Elegir winner current.
  let winnerCurrentId: string | null = null;
  if (currents.length > 0) {
    let winner: ForecastRunFs = currents[0]!;
    for (const c of currents.slice(1)) {
      if (toDate(c.generatedAt) > toDate(winner.generatedAt)) winner = c;
    }
    winnerCurrentId = winner.versionId;
  }

  for (const r of parsedRecs) {
    rawValidated.push(r);
    const isCurrent = r.versionId === winnerCurrentId;
    runs.push({
      version_id: r.versionId,
      approach: r.approach,
      generated_at: toIso(r.generatedAt),
      is_current: isCurrent,
      wape_median: r.wapeMedian ?? null,
      n_subfamilias: r.nSubfamilias,
      n_wape_lt_03: r.nWapeLt03,
      n_wape_lt_05: r.nWapeLt05,
      legacy_firestore_id: r.versionId,
      source_updated_at: toIsoOrNull(r.updatedAt ?? null),
    });

    for (const s of r.subfamilias) {
      subfamilias.push({
        version_id: r.versionId,
        subfamilia_slug: s.subfamiliaSlug,
        subfamilia: s.subfamilia,
        wape: s.wape ?? null,
        bias: s.bias ?? null,
        mae: s.mae ?? null,
        n_obs: s.nObs,
        horizon: s.horizon,
        backtest_h: s.backtestH ?? null,
        backtest_windows: s.backtestWindows ?? null,
        approach: s.approach,
      });
      for (const p of s.forecast) {
        points.push({
          version_id: r.versionId,
          subfamilia_slug: s.subfamiliaSlug,
          ds: p.ds,
          h: p.h,
          y_hat: p.yHat,
          pi_lo: p.piLo ?? null,
          pi_hi: p.piHi ?? null,
          model: p.model,
          alpha: p.alpha ?? null,
        });
      }
    }
  }

  return { runs, subfamilias, points, rawValidated };
}

export function transformForecastConfig(
  records: unknown[],
  quarantine: QuarantineBucket,
  runId: string,
  sourceSystem: 'firestore' | 'fixtures' | 'emulator',
): { rows: ForecastConfigPg[]; rawValidated: ForecastConfigFs[] } {
  const rows: ForecastConfigPg[] = [];
  const rawValidated: ForecastConfigFs[] = [];
  for (const rec of records) {
    const parsed = forecastConfigFsSchema.safeParse(rec);
    if (!parsed.success) {
      quarantine.push({
        runId,
        sourceSystem,
        entity: 'forecast_config',
        sourceDocId: readIdLike(rec, 'key'),
        reasonCode: 'zod_invalid',
        reasonDetail: flatZodErr(parsed.error),
        rawJson: rec,
      });
      continue;
    }
    const c = parsed.data;
    if (c.valueNumeric == null && c.valueBoolean == null && c.valueText == null) {
      quarantine.push({
        runId,
        sourceSystem,
        entity: 'forecast_config',
        sourceDocId: c.key,
        reasonCode: 'unknown_shape',
        reasonDetail: 'forecast_config requiere al menos un value',
        rawJson: rec,
      });
      continue;
    }
    rawValidated.push(c);
    rows.push({
      bucket: c.bucket,
      key: c.key,
      value_numeric: c.valueNumeric ?? null,
      value_boolean: c.valueBoolean ?? null,
      value_text: c.valueText ?? null,
      updated_by: c.updatedBy ?? null,
    });
  }
  return { rows, rawValidated };
}

export async function migrateForecast(
  runsRecords: unknown[],
  configRecords: unknown[],
  writer: MigrateForecastWriter,
  quarantine: QuarantineBucket,
  options: {
    commit: boolean;
    runId: string;
    sourceSystem: 'firestore' | 'fixtures' | 'emulator';
  },
): Promise<MigrateForecastResult> {
  const beforeRuns = quarantine.countByEntity('forecast_run');
  const beforeCfg = quarantine.countByEntity('forecast_config');

  const { runs, subfamilias, points, rawValidated } = transformForecastRuns(
    runsRecords,
    quarantine,
    options.runId,
    options.sourceSystem,
  );
  const cfg = transformForecastConfig(configRecords, quarantine, options.runId, options.sourceSystem);

  const afterRuns = quarantine.countByEntity('forecast_run');
  const afterCfg = quarantine.countByEntity('forecast_config');

  const checksumRunsIn = checksumRecords(
    rawValidated as unknown as Array<Record<string, unknown>>,
    ['versionId', 'approach'],
  );
  const checksumRunsOut = checksumRecords(
    runs as unknown as Array<Record<string, unknown>>,
    ['version_id', 'approach'],
  );

  if (options.commit) {
    await writer.upsertRuns(runs);
    await writer.upsertSubfamilias(subfamilias);
    await writer.upsertPoints(points);
    await writer.upsertConfig(cfg.rows);
  }

  return {
    countInRuns: runsRecords.length,
    countInConfig: configRecords.length,
    countOutRuns: runs.length,
    countOutSubfamilias: subfamilias.length,
    countOutPoints: points.length,
    countOutConfig: cfg.rows.length,
    skippedRunsCount: afterRuns - beforeRuns,
    skippedConfigCount: afterCfg - beforeCfg,
    checksumRunsIn,
    checksumRunsOut,
  };
}

function readIdLike(rec: unknown, key: string): string | null {
  if (typeof rec === 'object' && rec !== null && key in rec) {
    const v = (rec as Record<string, unknown>)[key];
    return typeof v === 'string' ? v : null;
  }
  return null;
}

function toDate(v: Date | string): Date {
  if (v instanceof Date) return v;
  return new Date(v);
}

function toIso(v: Date | string): string {
  return toDate(v).toISOString();
}

function toIsoOrNull(v: Date | string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  return toIso(v);
}

function flatZodErr(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
}
