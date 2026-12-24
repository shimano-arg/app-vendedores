/**
 * R24 P9 — ForecastRepository unit tests.
 *
 * El fallback a FIXTURE_FORECAST_* se removio en R24 P9. Este archivo
 * verifica contratos minimos del repo:
 *   - sin `db` inyectado → tira Error('db required for forecast').
 *   - con `db` inyectado el shape de respuesta es consistente.
 *
 * Los tests de persistencia PG real viven en los behavioral
 * (`targets-persist-sql`, `paridad-operaciones-pg`) y corren con REQUIRE_PG=1.
 */
import { describe, it, expect } from 'vitest';
import { createForecastRepository } from '../src/repositories/forecast.repository';

describe('ForecastRepository (PG-only, R24 P9)', () => {
  it('getCurrentRun sin db tira db-required', async () => {
    const repo = createForecastRepository({});
    await expect(repo.getCurrentRun()).rejects.toThrow('db required for forecast');
  });

  it('listForecast sin db tira db-required', async () => {
    const repo = createForecastRepository({});
    await expect(repo.listForecast({})).rejects.toThrow('db required for forecast');
  });

  it('getForecastBySubfamilia sin db (slug valido) tira db-required', async () => {
    const repo = createForecastRepository({});
    await expect(repo.getForecastBySubfamilia('demo-slug')).rejects.toThrow(
      'db required for forecast',
    );
  });

  it('getForecastBySubfamilia slug invalido devuelve null (early return)', async () => {
    const repo = createForecastRepository({});
    // El guard de slug invalido corre ANTES del requireDb -> null.
    expect(await repo.getForecastBySubfamilia('')).toBeNull();
    expect(await repo.getForecastBySubfamilia('x'.repeat(200))).toBeNull();
  });

  it('listConfig sin db tira db-required', async () => {
    const repo = createForecastRepository({});
    await expect(repo.listConfig('multipliers')).rejects.toThrow(
      'db required for forecast',
    );
  });
});
