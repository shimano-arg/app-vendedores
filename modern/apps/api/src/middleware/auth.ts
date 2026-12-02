import type { MiddlewareHandler } from 'hono';
import {
  JwtError,
  verifyTestJwt,
  verifyFirebaseIdToken,
  type DecodedToken,
  type UserRole,
} from '../auth/jwt.js';
import { env } from '../env.js';
import { devAuthMiddleware, isDevAuthModeEnabled } from './auth-dev.js';

/**
 * Middleware de autenticacion.
 *
 * Flow:
 *   1. Lee header Authorization Bearer ID_TOKEN.
 *   2. Si falta -> 401 missing_token.
 *   3. Segun AUTH_PROVIDER:
 *        - test     -> verifyTestJwt(token, AUTH_JWT_SECRET)
 *        - firebase -> verifyFirebaseIdToken(token)  (no activo en scaffold)
 *   4. Si invalido -> 401 con code tipado (sin filtrar detalles internos).
 *   5. Inyecta auth en el contexto: userId, email, role, vendorKey.
 *
 * NO usamos Clerk (prohibido R9 Section 11 + R10 Section 9).
 *
 * Importante: NO loggear el token ni la firma. Solo loggear el sub
 * del decoded (ya validado) y el code del error en caso de fallo.
 */

export interface AuthContext {
  readonly userId: string;
  readonly email: string | null;
  readonly role: UserRole;
  readonly vendorKey: string | null;
}

export type AuthVariables = {
  auth: AuthContext;
  requestId: string;
};

function extractBearer(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? (m[1] ?? null) : null;
}

async function verifyToken(token: string): Promise<DecodedToken> {
  // R11 §10 hardening: issuer/audience/iat-age verification.
  // - expectedIssuer: fail si iss != AUTH_JWT_ISSUER (si el claim esta presente).
  // - expectedAudience: fail si aud != AUTH_JWT_AUDIENCE.
  // - maxIatAgeSec: fail si iat < now - AUTH_JWT_MAX_IAT_AGE_SEC.
  // - allowMissingIss/Aud: true en test-mode (back-compat con tests existentes
  //   que no emiten iss/aud explicitamente), false implicito en firebase-mode
  //   donde iss/aud SIEMPRE vienen del IdP.
  const options = {
    expectedIssuer: env.AUTH_JWT_ISSUER,
    expectedAudience: env.AUTH_JWT_AUDIENCE,
    maxIatAgeSec: env.AUTH_JWT_MAX_IAT_AGE_SEC,
    allowMissingIss: env.AUTH_PROVIDER === 'test',
    allowMissingAud: env.AUTH_PROVIDER === 'test',
  };
  if (env.AUTH_PROVIDER === 'firebase') {
    return verifyFirebaseIdToken(token, options);
  }
  return verifyTestJwt(token, env.AUTH_JWT_SECRET, options);
}

export const requireAuth: MiddlewareHandler<{ Variables: AuthVariables }> = async (c, next) => {
  // R24 §P4 — Dev-mode shortcut: si AUTH_MODE=emulator + NODE_ENV=development +
  // FIREBASE_AUTH_EMULATOR_HOST presentes, delegar al devAuthMiddleware que acepta
  // JWT alg=none del Firebase Auth Emulator. Fail-closed por los 3 guards del
  // propio devAuthMiddleware; en prod ninguna de las 3 env vars está seteada.
  if (isDevAuthModeEnabled()) {
    return devAuthMiddleware(c, next);
  }

  const token = extractBearer(c.req.header('authorization'));
  if (!token) {
    return c.json({ error: 'unauthorized', code: 'missing_token' }, 401);
  }

  try {
    const decoded = await verifyToken(token);
    const auth: AuthContext = {
      userId: decoded.sub,
      email: decoded.email,
      role: decoded.role,
      vendorKey: decoded.vendorKey,
    };
    c.set('auth', auth);
    await next();
    return;
  } catch (err) {
    const code = err instanceof JwtError ? err.code : 'invalid_signature';
    return c.json({ error: 'unauthorized', code }, 401);
  }
};

/**
 * Middleware de autorizacion por rol.
 * Debe usarse DESPUES de requireAuth.
 * Rechazo por defecto: si c.var.auth no esta o el rol no esta en la lista,
 * devuelve 403.
 */
export function requireRole(
  allowed: readonly UserRole[],
): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const auth = c.get('auth');
    if (!auth) {
      return c.json({ error: 'forbidden', code: 'auth_not_resolved' }, 403);
    }
    if (!allowed.includes(auth.role)) {
      return c.json(
        { error: 'forbidden', code: 'role_not_allowed', required: allowed, got: auth.role },
        403,
      );
    }
    await next();
  };
}

/**
 * Helper para aislamiento por vendedor.
 * Pasa la validacion si:
 *   - role es admin (acceso global), o
 *   - auth.vendorKey === targetVendorKey.
 */
export function assertVendorScope(auth: AuthContext, targetVendorKey: string): boolean {
  if (auth.role === 'admin') return true;
  if (auth.vendorKey && auth.vendorKey === targetVendorKey) return true;
  return false;
}
