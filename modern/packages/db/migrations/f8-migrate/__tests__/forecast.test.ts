/**
 * Unit tests forecast transformer.
 */

import { describe, it, expect } from 'vitest';
import { transformForecastRuns, transformForecastConfig } from '../src/collections/forecast.js';
import { QuarantineBucket } from '../src/quarantine.js';

const RUN_A = {
  versionId: 'v-a',
  approach: 'statsforecast',
  generatedAt: '2026-10-01T00:00:00Z',
  isCurrent: true,
  nSubfamilias: 1,
  nWapeLt03: 0,
  nWapeLt05: 1,
  subfamilias: [
    {
      subfamiliaSlug: 'sim-a',
      subfamilia: 'SIM A',
      wape: 0.4,
      nObs: 10,
      horizon: 3,
      approach: 'statsforecast',
      forecast: [
        { ds: '2026-11-01', h: 1, yHat: 10, model: 'autoarima' },
      ],
    },
  ],
};

const RUN_B = {
  versionId: 'v-b',
  approach: 'statsforecast',
  generatedAt: '2026-11-01T00:00:00Z',
  isCurrent: true,
  subfamilias: [],
};

const RUN_BAD = { versionId: '', generatedAt: 'nope' };

describe('forecast transformer', () => {
  it('F.1 solo 1 run queda is_current=true (gana el mas reciente)', () => {
    const q = new QuarantineBucket();
    const r = transformForecastRuns([RUN_A, RUN_B], q, 'run-1', 'fixtures');
    expect(r.runs.length).toBe(2);
    const currents = r.runs.filter((x) => x.is_current);
    expect(currents.length).toBe(1);
    expect(currents[0]!.version_id).toBe('v-b');
  });

  it('F.2 shape invalido va a quarantine', () => {
    const q = new QuarantineBucket();
    const r = transformForecastRuns([RUN_BAD], q, 'run-1', 'fixtures');
    expect(r.runs.length).toBe(0);
    expect(q.all.length).toBe(1);
    expect(q.all[0]!.reasonCode).toBe('zod_invalid');
  });

  it('forecast_config: value ausente va a quarantine', () => {
    const q = new QuarantineBucket();
    const r = transformForecastConfig(
      [
        { bucket: 'multipliers', key: 'k1', valueNumeric: 1.0 },
        { bucket: 'multipliers', key: 'k2' },
      ],
      q,
      'run-1',
      'fixtures',
    );
    expect(r.rows.length).toBe(1);
    expect(q.countByEntity('forecast_config')).toBe(1);
    expect(q.all[0]!.reasonCode).toBe('unknown_shape');
  });
});
