import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { ForecastQuerySchema, ForecastUploadSchema, ForecastConfigBucketEnum } from '@shimano/shared';
import { requireAuth, requireRole, type AuthVariables } from '../middleware/auth.js';
import { createForecastRepository } from '../repositories/forecast.repository.js';
import { getDb } from '../db.js';

export const forecastRoute = new Hono<{ Variables: AuthVariables }>();

/**
 * Forecast (R15 §9 Bloque C 2).
 *
 * Legacy es Mariano-only (firestore.rules 874-888). En modern mapeamos
 * a requireRole(['admin']) tanto para read como write.
 */

const SlugParam = z.object({ slug: z.string().min(1).max(128) });
const BucketParam = z.object({ bucket: ForecastConfigBucketEnum });

forecastRoute.use('/forecast', requireAuth, requireRole(['admin']));
forecastRoute.use('/forecast/*', requireAuth, requireRole(['admin']));

forecastRoute.get('/forecast', zValidator('query', ForecastQuerySchema), async (c) => {
  const query = c.req.valid('query');
  const repo = createForecastRepository({ db: getDb() });
  const result = await repo.listForecast(query);
  return c.json(result);
});

forecastRoute.get(
  '/forecast/by-slug/:slug',
  zValidator('param', SlugParam),
  async (c) => {
    const { slug } = c.req.valid('param');
    const repo = createForecastRepository({ db: getDb() });
    const fx = await repo.getForecastBySubfamilia(slug);
    if (!fx) return c.json({ error: 'forecast_not_found', slug }, 404);
    return c.json(fx);
  },
);

forecastRoute.post(
  '/forecast',
  zValidator('json', ForecastUploadSchema),
  async (c) => {
    const payload = c.req.valid('json');
    const repo = createForecastRepository({ db: getDb() });
    const run = await repo.uploadForecast(payload);
    return c.json({ ok: true, run }, 201);
  },
);

forecastRoute.get(
  '/forecast/config/:bucket',
  zValidator('param', BucketParam),
  async (c) => {
    const { bucket } = c.req.valid('param');
    const repo = createForecastRepository({ db: getDb() });
    const list = await repo.listConfig(bucket);
    return c.json({ data: list, bucket });
  },
);
