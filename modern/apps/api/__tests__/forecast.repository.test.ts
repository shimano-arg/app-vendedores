import { describe, it, expect } from 'vitest';
import { createForecastRepository } from '../src/repositories/forecast.repository';
import { FIXTURE_FORECAST_SUBFAMILIAS, FIXTURE_FORECAST_RUN, FIXTURE_FORECAST_CONFIG } from '@shimano/shared';

describe('ForecastRepository (fixtures)', () => {
  it('getCurrentRun devuelve el fixture', async () => {
    const repo = createForecastRepository({});
    const run = await repo.getCurrentRun();
    expect(run?.versionId).toBe(FIXTURE_FORECAST_RUN.versionId);
    expect(run?.isCurrent).toBe(true);
  });

  it('listForecast devuelve todos ordenados por WAPE asc', async () => {
    const repo = createForecastRepository({});
    const r = await repo.listForecast({});
    expect(r.total).toBe(FIXTURE_FORECAST_SUBFAMILIAS.length);
    for (let i = 1; i < r.data.length; i++) {
      expect((r.data[i - 1]!.wape ?? 999) <= (r.data[i]!.wape ?? 999)).toBe(true);
    }
  });

  it('listForecast filtra por rango WAPE', async () => {
    const repo = createForecastRepository({});
    const r = await repo.listForecast({ minWape: '0.3', maxWape: '0.6' });
    for (const f of r.data) {
      expect(f.wape).not.toBeNull();
      expect(f.wape!).toBeGreaterThanOrEqual(0.3);
      expect(f.wape!).toBeLessThanOrEqual(0.6);
    }
  });

  it('listForecast filtra por subfamilia (substring case-insensitive)', async () => {
    const repo = createForecastRepository({});
    const r = await repo.listForecast({ subfamilia: 'REELS' });
    expect(r.data.some((f) => f.subfamiliaSlug === 'fx-reels-casting')).toBe(true);
  });

  it('listForecast pagina', async () => {
    const repo = createForecastRepository({});
    const r = await repo.listForecast({ limit: '1', offset: '1' });
    expect(r.data.length).toBe(1);
    expect(r.offset).toBe(1);
  });

  it('getForecastBySubfamilia existente', async () => {
    const repo = createForecastRepository({});
    const fx = await repo.getForecastBySubfamilia('fx-reels-casting');
    expect(fx).not.toBeNull();
    expect(fx?.subfamiliaSlug).toBe('fx-reels-casting');
    expect(fx?.forecast.length).toBeGreaterThanOrEqual(1);
  });

  it('getForecastBySubfamilia inexistente devuelve null', async () => {
    const repo = createForecastRepository({});
    expect(await repo.getForecastBySubfamilia('ghost-slug')).toBeNull();
  });

  it('getForecastBySubfamilia slug invalido devuelve null', async () => {
    const repo = createForecastRepository({});
    expect(await repo.getForecastBySubfamilia('')).toBeNull();
    expect(await repo.getForecastBySubfamilia('x'.repeat(200))).toBeNull();
  });

  it('uploadForecast valida consistencia run/subfamilias', async () => {
    const repo = createForecastRepository({});
    await expect(
      repo.uploadForecast({
        run: { ...FIXTURE_FORECAST_RUN, nSubfamilias: 99 },
        subfamilias: FIXTURE_FORECAST_SUBFAMILIAS,
      }),
    ).rejects.toThrow();
  });

  it('uploadForecast fixtures devuelve run', async () => {
    const repo = createForecastRepository({});
    const run = await repo.uploadForecast({
      run: FIXTURE_FORECAST_RUN,
      subfamilias: FIXTURE_FORECAST_SUBFAMILIAS,
    });
    expect(run.versionId).toBe(FIXTURE_FORECAST_RUN.versionId);
  });

  it('listConfig(multipliers)', async () => {
    const repo = createForecastRepository({});
    const list = await repo.listConfig('multipliers');
    expect(list.every((c) => c.bucket === 'multipliers')).toBe(true);
    expect(list.length).toBeGreaterThanOrEqual(1);
  });

  it('listConfig(discontinued_skus)', async () => {
    const repo = createForecastRepository({});
    const list = await repo.listConfig('discontinued_skus');
    expect(list.every((c) => c.bucket === 'discontinued_skus')).toBe(true);
    expect(list.length).toBe(
      FIXTURE_FORECAST_CONFIG.filter((c) => c.bucket === 'discontinued_skus').length,
    );
  });
});
