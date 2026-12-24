import { describe, it, expect } from 'vitest';
import {
  ForecastPointSchema,
  ForecastSubfamiliaOutputSchema,
  ForecastRunSchema,
  ForecastUploadSchema,
  ForecastQuerySchema,
  ForecastConfigEntrySchema,
  FIXTURE_FORECAST_RUN,
  FIXTURE_FORECAST_SUBFAMILIAS,
  FIXTURE_FORECAST_CONFIG,
} from '../src/index.js';

/**
 * R15 §9 Bloque C (2) — Zod Forecast.
 */

describe('ForecastPointSchema', () => {
  const base = () => ({
    ds: '2026-12-01',
    h: 1,
    yHat: 10,
    piLo: 5,
    piHi: 15,
    model: 'ETS',
    alpha: 0.5,
  });

  it('parse(valido) OK', () => {
    expect(() => ForecastPointSchema.parse(base())).not.toThrow();
  });

  it('rechaza ds con formato incorrecto', () => {
    expect(ForecastPointSchema.safeParse({ ...base(), ds: '2026/12/01' }).success).toBe(false);
    expect(ForecastPointSchema.safeParse({ ...base(), ds: '2026-12' }).success).toBe(false);
  });

  it('rechaza piLo > piHi', () => {
    expect(ForecastPointSchema.safeParse({ ...base(), piLo: 20, piHi: 10 }).success).toBe(false);
  });

  it('acepta piLo/piHi null', () => {
    expect(() =>
      ForecastPointSchema.parse({ ...base(), piLo: null, piHi: null }),
    ).not.toThrow();
  });

  it('rechaza alpha fuera de [0,1]', () => {
    expect(ForecastPointSchema.safeParse({ ...base(), alpha: 1.5 }).success).toBe(false);
    expect(ForecastPointSchema.safeParse({ ...base(), alpha: -0.1 }).success).toBe(false);
  });

  it('rechaza yHat negativo', () => {
    expect(ForecastPointSchema.safeParse({ ...base(), yHat: -1 }).success).toBe(false);
  });

  it('rechaza h fuera de [1, 24]', () => {
    expect(ForecastPointSchema.safeParse({ ...base(), h: 0 }).success).toBe(false);
    expect(ForecastPointSchema.safeParse({ ...base(), h: 25 }).success).toBe(false);
  });
});

describe('ForecastSubfamiliaOutputSchema', () => {
  it('parse acepta cada fixture', () => {
    for (const f of FIXTURE_FORECAST_SUBFAMILIAS) {
      expect(() => ForecastSubfamiliaOutputSchema.parse(f)).not.toThrow();
    }
  });

  it('rechaza slug con mayusculas', () => {
    const r = ForecastSubfamiliaOutputSchema.safeParse({
      ...FIXTURE_FORECAST_SUBFAMILIAS[0]!,
      subfamiliaSlug: 'Fx-REELS',
    });
    expect(r.success).toBe(false);
  });

  it('rechaza ds duplicados', () => {
    const base = FIXTURE_FORECAST_SUBFAMILIAS[0]!;
    const dup = {
      ...base,
      forecast: [base.forecast[0]!, { ...base.forecast[1]!, ds: base.forecast[0]!.ds }],
    };
    expect(ForecastSubfamiliaOutputSchema.safeParse(dup).success).toBe(false);
  });

  it('rechaza punto con h > horizon', () => {
    const base = FIXTURE_FORECAST_SUBFAMILIAS[1]!; // horizon 3
    const bad = {
      ...base,
      forecast: [...base.forecast, { ...base.forecast[0]!, ds: '2027-06-01', h: 5 }],
    };
    expect(ForecastSubfamiliaOutputSchema.safeParse(bad).success).toBe(false);
  });

  it('metrics.wape puede ser null', () => {
    const base = FIXTURE_FORECAST_SUBFAMILIAS[0]!;
    expect(() =>
      ForecastSubfamiliaOutputSchema.parse({
        ...base,
        metrics: { wape: null, bias: null, mae: null, nObs: 0 },
      }),
    ).not.toThrow();
  });
});

describe('ForecastRunSchema', () => {
  it('parse fixture', () => {
    expect(() => ForecastRunSchema.parse(FIXTURE_FORECAST_RUN)).not.toThrow();
  });

  it('rechaza generatedAt no-ISO', () => {
    expect(
      ForecastRunSchema.safeParse({ ...FIXTURE_FORECAST_RUN, generatedAt: '2026/11/30' }).success,
    ).toBe(false);
  });

  it('wapeMedian null OK', () => {
    const parsed = ForecastRunSchema.parse({ ...FIXTURE_FORECAST_RUN, wapeMedian: null });
    expect(parsed.wapeMedian).toBeNull();
  });
});

describe('ForecastUploadSchema', () => {
  it('parse fixture completo', () => {
    expect(() =>
      ForecastUploadSchema.parse({
        run: FIXTURE_FORECAST_RUN,
        subfamilias: FIXTURE_FORECAST_SUBFAMILIAS,
      }),
    ).not.toThrow();
  });

  it('rechaza subfamiliaSlug duplicado', () => {
    const r = ForecastUploadSchema.safeParse({
      run: { ...FIXTURE_FORECAST_RUN, nSubfamilias: 2 },
      subfamilias: [
        FIXTURE_FORECAST_SUBFAMILIAS[0]!,
        { ...FIXTURE_FORECAST_SUBFAMILIAS[1]!, subfamiliaSlug: FIXTURE_FORECAST_SUBFAMILIAS[0]!.subfamiliaSlug },
      ],
    });
    expect(r.success).toBe(false);
  });

  it('rechaza mismatch nSubfamilias vs .length', () => {
    const r = ForecastUploadSchema.safeParse({
      run: { ...FIXTURE_FORECAST_RUN, nSubfamilias: 99 },
      subfamilias: FIXTURE_FORECAST_SUBFAMILIAS,
    });
    expect(r.success).toBe(false);
  });
});

describe('ForecastQuerySchema', () => {
  it('coerce numericos', () => {
    const q = ForecastQuerySchema.parse({ minWape: '0.2', maxWape: '0.8' });
    expect(q.minWape).toBe(0.2);
    expect(q.maxWape).toBe(0.8);
  });
});

describe('ForecastConfigEntrySchema', () => {
  it('parse multipliers requiere valueNumeric', () => {
    expect(() =>
      ForecastConfigEntrySchema.parse({
        bucket: 'multipliers',
        key: 'x',
        valueNumeric: 1.2,
        valueBoolean: null,
        valueText: null,
        updatedBy: null,
      }),
    ).not.toThrow();

    expect(
      ForecastConfigEntrySchema.safeParse({
        bucket: 'multipliers',
        key: 'x',
        valueNumeric: null,
        valueBoolean: true,
        valueText: null,
        updatedBy: null,
      }).success,
    ).toBe(false);
  });

  it('parse discontinued_skus requiere valueBoolean', () => {
    expect(() =>
      ForecastConfigEntrySchema.parse({
        bucket: 'discontinued_skus',
        key: 'SKU-X',
        valueNumeric: null,
        valueBoolean: true,
        valueText: null,
        updatedBy: null,
      }),
    ).not.toThrow();
    expect(
      ForecastConfigEntrySchema.safeParse({
        bucket: 'discontinued_skus',
        key: 'SKU-X',
        valueNumeric: 1,
        valueBoolean: null,
        valueText: null,
        updatedBy: null,
      }).success,
    ).toBe(false);
  });

  it('parse cada fixture', () => {
    for (const c of FIXTURE_FORECAST_CONFIG) {
      expect(() => ForecastConfigEntrySchema.parse(c)).not.toThrow();
    }
  });
});
