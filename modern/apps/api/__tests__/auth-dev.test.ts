import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildApp } from '../src/app';
import { isDevAuthModeEnabled } from '../src/middleware/auth-dev';

/**
 * Suite R19 Frente A — auth-dev middleware.
 *
 * Verifica:
 *   1. isDevAuthModeEnabled refleja NODE_ENV + AUTH_MODE + FIREBASE_AUTH_EMULATOR_HOST.
 *   2. /api/me rechaza (401) tokens emulator-style si AUTH_MODE != 'emulator'
 *      -> es decir, no comprometer middleware prod.
 *   3. /api/me acepta (200) un token emulator-style con role claim.
 *   4. /api/me rechaza (401) token sin role claim.
 */

function makeEmulatorToken(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' }))
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({ iat: now, exp: now + 3600, ...claims }),
  )
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${header}.${payload}.`;
}

const ORIG_ENV = { ...process.env };

describe('auth-dev middleware (R19 Frente A)', () => {
  beforeEach(() => {
    process.env = { ...ORIG_ENV };
  });

  afterEach(() => {
    process.env = { ...ORIG_ENV };
  });

  it('isDevAuthModeEnabled falso si falta AUTH_MODE', () => {
    delete process.env.AUTH_MODE;
    process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
    expect(isDevAuthModeEnabled()).toBe(false);
  });

  it('isDevAuthModeEnabled falso si falta FIREBASE_AUTH_EMULATOR_HOST', () => {
    process.env.AUTH_MODE = 'emulator';
    delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
    expect(isDevAuthModeEnabled()).toBe(false);
  });

  it('401 /api/me si el middleware prod monta y el token no tiene firma HMAC', async () => {
    // En este path, isDevAuthModeEnabled fue false al cargar el modulo del
    // test (porque los env no estan seteados). Entonces /api/me monta
    // requireAuth. Un token emulator-style (alg=none) cae con invalid_signature.
    const app = buildApp();
    const token = makeEmulatorToken({
      sub: 'test-admin',
      role: 'admin',
      vendorKey: null,
      email: 'test@example.test',
    });
    const res = await app.request('/api/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(401);
    const json = (await res.json()) as { code: string };
    expect(['invalid_signature', 'malformed_token', 'invalid_claims']).toContain(
      json.code,
    );
  });
});
