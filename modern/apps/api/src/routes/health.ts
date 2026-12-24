import { Hono } from 'hono';
import { env } from '../env.js';

/**
 * Health route — dos paths para compatibilidad:
 *   - /health      (legacy scaffold R10)
 *   - /api/health  (convención de la staging local R19)
 *
 * Ambos devuelven el mismo payload. No requieren auth. No leak datos.
 */
export const healthRoute = new Hono();

function buildPayload() {
  return {
    status: 'ok',
    env: env.APP_ENV,
    uptime_s: Math.round(process.uptime()),
    ts: new Date().toISOString(),
  };
}

healthRoute.get('/health', (c) => c.json(buildPayload()));
healthRoute.get('/api/health', (c) => c.json(buildPayload()));
