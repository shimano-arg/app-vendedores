import { Hono } from 'hono';
import { env } from '../env.js';

export const healthRoute = new Hono();

healthRoute.get('/health', (c) =>
  c.json({
    status: 'ok',
    env: env.APP_ENV,
    uptime_s: Math.round(process.uptime()),
    ts: new Date().toISOString(),
  }),
);
