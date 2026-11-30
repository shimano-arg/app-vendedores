import type { MiddlewareHandler } from 'hono';
import { env } from '../env.js';

/**
 * Logger estructurado JSON-lines + metricas in-memory.
 *
 * Diseño:
 *  - NO depende de pino en runtime (R10 Section 9: zero cloud deps).
 *    Formato compatible pino (mismo shape ts/level/msg/reqId/method/url/status),
 *    asi al activar pino en staging se puede reemplazar sin tocar los consumers.
 *  - NO logea headers crudos (podrian incluir Authorization bearer).
 *  - request id: X-Request-Id entrante o generado via crypto.randomUUID().
 *  - Solo loggeamos auth.userId / auth.role (NUNCA el token completo).
 */

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
type Level = keyof typeof LEVELS;

function enabled(level: Level): boolean {
  return LEVELS[level] >= LEVELS[env.LOG_LEVEL];
}

export function log(level: Level, msg: string, fields: Record<string, unknown> = {}): void {
  if (!enabled(level)) return;
  const entry = {
    ts: new Date().toISOString(),
    level,
    msg,
    env: env.APP_ENV,
    ...fields,
  };
  // eslint-disable-next-line no-console
  console.log(JSON.stringify(entry));
}

/**
 * Metricas in-memory: counts por endpoint + p50/p95 de latencia.
 * NO es persistente: rescatamos en /metrics (si se expone) o en tests.
 * En prod se reemplaza por OpenTelemetry/Prometheus.
 */
interface EndpointMetric {
  count: number;
  errors: number;
  durationsMs: number[]; // ring buffer simple
}

const metrics = new Map<string, EndpointMetric>();
const MAX_SAMPLES = 1000;

function record(route: string, durationMs: number, status: number): void {
  const key = route;
  let m = metrics.get(key);
  if (!m) {
    m = { count: 0, errors: 0, durationsMs: [] };
    metrics.set(key, m);
  }
  m.count += 1;
  if (status >= 500) m.errors += 1;
  if (m.durationsMs.length >= MAX_SAMPLES) m.durationsMs.shift();
  m.durationsMs.push(durationMs);
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx] ?? 0;
}

export function snapshotMetrics(): Array<{
  route: string;
  count: number;
  errors: number;
  p50_ms: number;
  p95_ms: number;
}> {
  const out: Array<{
    route: string;
    count: number;
    errors: number;
    p50_ms: number;
    p95_ms: number;
  }> = [];
  for (const [route, m] of metrics.entries()) {
    const sorted = [...m.durationsMs].sort((a, b) => a - b);
    out.push({
      route,
      count: m.count,
      errors: m.errors,
      p50_ms: percentile(sorted, 50),
      p95_ms: percentile(sorted, 95),
    });
  }
  return out.sort((a, b) => a.route.localeCompare(b.route));
}

export function resetMetrics(): void {
  metrics.clear();
}

/**
 * Middleware estructurado:
 *  - setea requestId en c.var
 *  - al terminar, loggea 1 linea JSON + actualiza metrics.
 */
export const structuredLogger: MiddlewareHandler = async (c, next) => {
  const start = Date.now();
  const method = c.req.method;
  const url = c.req.path;
  const reqId = c.req.header('x-request-id') ?? crypto.randomUUID();
  c.set('requestId', reqId);
  // Propagamos el id al cliente (correlacion end-to-end).
  c.res.headers.set('x-request-id', reqId);

  await next();

  const duration = Date.now() - start;
  const status = c.res.status;
  // Si auth middleware corrio antes, podemos agregar userId/role (nunca el token).
  const auth = c.get('auth') as
    | { userId: string; role: string; vendorKey: string | null }
    | undefined;

  log(status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info', 'http_request', {
    reqId,
    method,
    url,
    status,
    duration_ms: duration,
    userId: auth?.userId ?? null,
    role: auth?.role ?? null,
    vendorKey: auth?.vendorKey ?? null,
  });

  record(`${method} ${url}`, duration, status);
};
