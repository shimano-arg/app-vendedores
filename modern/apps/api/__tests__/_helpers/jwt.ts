import { signTestJwt, type UserRole } from '../../src/auth/jwt';

/**
 * Helper de tests: construye tokens HS256 sinteticos con el mismo secret
 * default que lee env.ts cuando AUTH_JWT_SECRET no esta seteado.
 * Nunca usar en prod: HS256 compartido no es una integracion real de Firebase.
 */

export const TEST_SECRET = 'dev-only-secret-nunca-usar-en-prod-xxxxxxxxxxxx';

export interface MintTokenOpts {
  readonly sub?: string;
  readonly email?: string | null;
  readonly role: UserRole;
  readonly vendorKey: string | null;
  readonly expiresInSec?: number;
  readonly iat?: number;
  readonly exp?: number;
}

export function mintToken(opts: MintTokenOpts): string {
  return signTestJwt(
    {
      sub: opts.sub ?? 'test-user',
      email: opts.email === undefined ? 'test@example.test' : opts.email,
      role: opts.role,
      vendorKey: opts.vendorKey,
      ...(opts.iat !== undefined ? { iat: opts.iat } : {}),
      ...(opts.exp !== undefined ? { exp: opts.exp } : {}),
    },
    TEST_SECRET,
    opts.expiresInSec !== undefined ? { expiresInSec: opts.expiresInSec } : {},
  );
}

/**
 * Construye un header Authorization listo para app.request().
 */
export function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}
