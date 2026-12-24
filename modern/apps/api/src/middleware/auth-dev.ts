import type { MiddlewareHandler } from 'hono';
import type { AuthContext, AuthVariables } from './auth.js';
import type { UserRole } from '../auth/jwt.js';
import { env } from '../env.js';

/**
 * auth-dev.ts — Middleware de autenticacion SOLO para staging LOCAL.
 *
 * Reglas duras:
 *   1. Solo se activa cuando NODE_ENV === 'development' AND AUTH_MODE === 'emulator'.
 *      Cualquier otra combinacion devuelve 401 inmediatamente (fail-closed).
 *   2. NO toca el middleware `requireAuth` de prod (apps/api/src/middleware/auth.ts).
 *      El switch es explicito: la app de prod NUNCA debe importar este modulo
 *      (ni montarlo en el buildApp() productivo).
 *   3. Acepta tokens del Firebase Auth Emulator (prefix "owner." o tokens HS256
 *      sin firma real: el emulator emite JWT con alg=none). NO valida firma,
 *      NO contacta a Google. Solo parsea el payload para extraer sub/email/role.
 *   4. Siempre loguea un WARNING estructurado para que se vea claro que es dev.
 *
 * Como se activa (staging-local-start):
 *   setear NODE_ENV=development
 *   setear AUTH_MODE=emulator
 *   setear FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099
 *   # luego en app.ts, si AUTH_MODE === 'emulator', montar devAuthMiddleware
 *   # en vez de requireAuth para las rutas que lo necesiten.
 *
 * Token shape esperado (Firebase Emulator genera JWT con alg=none):
 *   header: { alg: 'none', typ: 'JWT' }  -- NO verificamos firma
 *   payload: {
 *     sub: 'local-uid-xxxxx',
 *     user_id: 'local-uid-xxxxx',
 *     email: 'synthetic+admin@test.local',
 *     firebase: { sign_in_provider: 'password' },
 *     iat, exp,
 *     // custom claims (role, vendorKey) inyectados via emulator API.
 *     role: 'admin',
 *     vendorKey: null
 *   }
 *
 * Fallback: si el token no tiene `role`, devolvemos 401 porque no sabemos
 * autorizar. NO defaulteamos a admin — eso seria bypass de seguridad.
 */

const VALID_ROLES: readonly UserRole[] = ['admin', 'vendedor', 'reader', 'vde'];

function base64UrlDecode(input: string): Buffer {
  const pad = input.length % 4 === 0 ? '' : '='.repeat(4 - (input.length % 4));
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/') + pad;
  return Buffer.from(b64, 'base64');
}

interface EmulatorPayload {
  readonly sub?: string;
  readonly user_id?: string;
  readonly email?: string;
  readonly role?: string;
  readonly vendorKey?: string | null;
  readonly iat?: number;
  readonly exp?: number;
}

function parseEmulatorToken(token: string): EmulatorPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const payloadStr = base64UrlDecode(parts[1]!).toString('utf-8');
    const payload = JSON.parse(payloadStr);
    if (typeof payload !== 'object' || payload === null) return null;
    return payload as EmulatorPayload;
  } catch {
    return null;
  }
}

function extractBearer(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? (m[1] ?? null) : null;
}

/**
 * Middleware de auth para staging LOCAL con Firebase Auth Emulator.
 *
 * Fail-closed: si NODE_ENV o AUTH_MODE no son los esperados, devuelve 401.
 * NO comprometer middleware prod: esta funcion solo debe montarse via
 * switch explicito en app.ts.
 */
export const devAuthMiddleware: MiddlewareHandler<{ Variables: AuthVariables }> = async (
  c,
  next,
) => {
  // Guard 1: NODE_ENV debe ser development.
  if (env.NODE_ENV !== 'development') {
    return c.json(
      { error: 'unauthorized', code: 'dev_middleware_requires_dev_env' },
      401,
    );
  }

  // Guard 2: AUTH_MODE flag debe ser explicitamente 'emulator'.
  const authMode = process.env.AUTH_MODE;
  if (authMode !== 'emulator') {
    return c.json(
      { error: 'unauthorized', code: 'dev_middleware_requires_auth_mode_emulator' },
      401,
    );
  }

  // Guard 3: FIREBASE_AUTH_EMULATOR_HOST debe estar seteado (safety: sin prod hit).
  if (!process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    return c.json(
      { error: 'unauthorized', code: 'firebase_auth_emulator_host_missing' },
      401,
    );
  }

  const token = extractBearer(c.req.header('authorization'));
  if (!token) {
    return c.json({ error: 'unauthorized', code: 'missing_token' }, 401);
  }

  const payload = parseEmulatorToken(token);
  if (!payload) {
    return c.json({ error: 'unauthorized', code: 'malformed_emulator_token' }, 401);
  }

  const sub = payload.sub ?? payload.user_id;
  if (typeof sub !== 'string' || sub.length === 0) {
    return c.json({ error: 'unauthorized', code: 'missing_sub' }, 401);
  }

  const role = payload.role;
  if (typeof role !== 'string' || !(VALID_ROLES as readonly string[]).includes(role)) {
    // Fail-closed: NUNCA defaultear a admin. Si el token no tiene role,
    // es un error de setup: crear el usuario via staging-local-create-user.ts.
    return c.json(
      {
        error: 'unauthorized',
        code: 'missing_role_claim',
        hint: 'Correr pnpm staging:local:create-user y usar el token impreso.',
      },
      401,
    );
  }

  // exp check opcional. Emulator emite exp ~1h adelantado.
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp === 'number' && payload.exp < now) {
    return c.json({ error: 'unauthorized', code: 'expired' }, 401);
  }

  const auth: AuthContext = {
    userId: sub,
    email: typeof payload.email === 'string' ? payload.email : null,
    role: role as UserRole,
    vendorKey:
      payload.vendorKey === null
        ? null
        : typeof payload.vendorKey === 'string'
          ? payload.vendorKey
          : null,
  };

  // Warning estructurado para que se vea claro en logs que es dev.
  // eslint-disable-next-line no-console
  console.log(
    JSON.stringify({
      level: 'warn',
      msg: 'dev_auth_accepted',
      note: 'auth-dev middleware active — NOT FOR PROD',
      userId: auth.userId,
      role: auth.role,
      path: c.req.path,
    }),
  );

  c.set('auth', auth);
  await next();
  return;
};

/**
 * Helper para decidir en app.ts si montar devAuthMiddleware o requireAuth.
 *
 * Reglas:
 *   - development + AUTH_MODE=emulator -> dev middleware OK.
 *   - cualquier otro combo              -> false (usar middleware prod).
 *
 * NO se exporta por default la activacion: el caller decide explicitamente.
 */
export function isDevAuthModeEnabled(): boolean {
  return (
    env.NODE_ENV === 'development' &&
    process.env.AUTH_MODE === 'emulator' &&
    typeof process.env.FIREBASE_AUTH_EMULATOR_HOST === 'string' &&
    process.env.FIREBASE_AUTH_EMULATOR_HOST.length > 0
  );
}
