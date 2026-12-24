import type { MiddlewareHandler } from 'hono';
import type { AuthVariables } from './auth.js';
import { env } from '../env.js';

/**
 * R18 Frente C — Service-token middleware.
 *
 * Endpoints `/internal/*` NO reciben JWT de usuario. Son disparados por
 * Cloud Scheduler o workers internos. Se autentican con un secret
 * compartido (SERVICE_TOKEN) en header `X-Service-Token`.
 *
 * Seguridad:
 *   - Comparacion CONSTANT TIME para evitar timing attacks.
 *   - Fallo = 401 code=invalid_service_token (sin leak del secret).
 *   - No loggear el token recibido.
 */

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

let cachedToken: string | null = null;

function getConfiguredToken(): string | null {
  if (cachedToken) return cachedToken;
  const t = (process.env.INTERNAL_SERVICE_TOKEN ?? '').trim();
  // En test/dev se permite default conocido via env si no viene explicito.
  if (t.length >= 32) {
    cachedToken = t;
    return t;
  }
  if (env.APP_ENV === 'dev' || env.APP_ENV === 'test') {
    cachedToken = 'dev-only-service-token-nunca-usar-en-prod-xxxxxxxxxxxx';
    return cachedToken;
  }
  return null;
}

export function resetServiceTokenCache(): void {
  cachedToken = null;
}

export const requireServiceToken: MiddlewareHandler<{ Variables: AuthVariables }> = async (
  c,
  next,
) => {
  const header = c.req.header('x-service-token');
  if (!header) {
    return c.json({ error: 'unauthorized', code: 'missing_service_token' }, 401);
  }
  const configured = getConfiguredToken();
  if (!configured) {
    return c.json({ error: 'unauthorized', code: 'service_token_not_configured' }, 500);
  }
  if (!constantTimeEqual(header.trim(), configured)) {
    return c.json({ error: 'unauthorized', code: 'invalid_service_token' }, 401);
  }
  // Inyectamos un auth sintetico para permitir seguir la misma shape en
  // handlers aguas abajo.
  c.set('auth', {
    userId: 'system:internal',
    email: null,
    role: 'admin',
    vendorKey: null,
  });
  await next();
};
