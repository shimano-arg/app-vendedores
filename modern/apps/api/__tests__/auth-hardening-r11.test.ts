/**
 * R11 §10 auth hardening — tests para verify completo server-side.
 *
 * R11 §10: "Verificar que la autenticación incluya validación real de tokens
 * server-side; Issuer y audience; Expiración; Identidad; Permisos; Roles;
 * Aislamiento por vendedor; Rechazo por defecto."
 *
 * Cubre:
 *   - 401 iat_too_old (fuera de ventana maxIatAgeSec).
 *   - 401 invalid_issuer (iss !== expected).
 *   - 401 invalid_audience (aud !== expected).
 *   - 401 invalid_claims cuando falta sub.
 *   - 403 role_not_allowed (role missing/invalid -> rechazo default).
 *   - Rechazo por defecto si cualquier verify falla.
 */

import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';
import { bearer, TEST_SECRET } from './_helpers/jwt';
import { signTestJwt, verifyTestJwt, JwtError } from '../src/auth/jwt';

/**
 * Helper: emite token HS256 sintetico con claims arbitrarios (incluido
 * iss/aud/iat/exp). Util para tests de hardening.
 */
function signWithClaims(partial: Partial<Record<string, unknown>>): string {
  const now = Math.floor(Date.now() / 1000);
  const defaults = {
    sub: 'test-user',
    email: 'test@example.test',
    role: 'vendedor',
    vendorKey: 'vendedor-1',
    iat: now,
    exp: now + 3600,
  };
  const merged = { ...defaults, ...partial };
  return signTestJwt(merged as Parameters<typeof signTestJwt>[0], TEST_SECRET);
}

describe('R11 §10 — verifyTestJwt unit tests (iss/aud/iat/sub)', () => {
  const SECRET = 'r11-test-secret-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';

  it('acepta token sin iss/aud cuando allowMissingIss+Aud=true (back-compat)', () => {
    const token = signTestJwt(
      { sub: 'u1', email: null, role: 'vendedor', vendorKey: 'v1' },
      SECRET,
    );
    // Sin options: no verify iss/aud.
    const decoded = verifyTestJwt(token, SECRET);
    expect(decoded.sub).toBe('u1');
  });

  it('rechaza iss distinto al esperado (invalid_issuer)', () => {
    const token = signTestJwt(
      { sub: 'u1', email: null, role: 'vendedor', vendorKey: 'v1', iss: 'attacker.example' },
      SECRET,
    );
    try {
      verifyTestJwt(token, SECRET, { expectedIssuer: 'legit.example' });
      expect.fail('deberia haber lanzado invalid_issuer');
    } catch (err) {
      expect(err).toBeInstanceOf(JwtError);
      expect((err as JwtError).code).toBe('invalid_issuer');
    }
  });

  it('acepta iss correcto', () => {
    const token = signTestJwt(
      { sub: 'u1', email: null, role: 'vendedor', vendorKey: 'v1', iss: 'legit.example' },
      SECRET,
    );
    const decoded = verifyTestJwt(token, SECRET, { expectedIssuer: 'legit.example' });
    expect(decoded.iss).toBe('legit.example');
  });

  it('rechaza iss ausente cuando allowMissingIss=false', () => {
    const token = signTestJwt(
      { sub: 'u1', email: null, role: 'vendedor', vendorKey: 'v1' },
      SECRET,
    );
    try {
      verifyTestJwt(token, SECRET, {
        expectedIssuer: 'legit.example',
        allowMissingIss: false,
      });
      expect.fail('deberia haber lanzado');
    } catch (err) {
      expect((err as JwtError).code).toBe('invalid_issuer');
    }
  });

  it('acepta iss ausente cuando allowMissingIss=true', () => {
    const token = signTestJwt(
      { sub: 'u1', email: null, role: 'vendedor', vendorKey: 'v1' },
      SECRET,
    );
    const decoded = verifyTestJwt(token, SECRET, {
      expectedIssuer: 'legit.example',
      allowMissingIss: true,
    });
    expect(decoded.iss).toBeUndefined();
  });

  it('rechaza aud distinto al esperado (invalid_audience)', () => {
    const token = signTestJwt(
      { sub: 'u1', email: null, role: 'vendedor', vendorKey: 'v1', aud: 'another-api' },
      SECRET,
    );
    try {
      verifyTestJwt(token, SECRET, { expectedAudience: 'our-api' });
      expect.fail('deberia haber lanzado invalid_audience');
    } catch (err) {
      expect((err as JwtError).code).toBe('invalid_audience');
    }
  });

  it('acepta aud correcto', () => {
    const token = signTestJwt(
      { sub: 'u1', email: null, role: 'vendedor', vendorKey: 'v1', aud: 'our-api' },
      SECRET,
    );
    const decoded = verifyTestJwt(token, SECRET, { expectedAudience: 'our-api' });
    expect(decoded.aud).toBe('our-api');
  });

  it('rechaza aud ausente cuando allowMissingAud=false', () => {
    const token = signTestJwt(
      { sub: 'u1', email: null, role: 'vendedor', vendorKey: 'v1' },
      SECRET,
    );
    try {
      verifyTestJwt(token, SECRET, {
        expectedAudience: 'our-api',
        allowMissingAud: false,
      });
      expect.fail('deberia haber lanzado');
    } catch (err) {
      expect((err as JwtError).code).toBe('invalid_audience');
    }
  });

  it('rechaza iat demasiado viejo (iat_too_old)', () => {
    const now = Math.floor(Date.now() / 1000);
    // iat 48h atras, exp lejano. maxIatAgeSec = 24h.
    const token = signTestJwt(
      { sub: 'u1', email: null, role: 'vendedor', vendorKey: 'v1', iat: now - 48 * 3600, exp: now + 3600 },
      SECRET,
    );
    try {
      verifyTestJwt(token, SECRET, { maxIatAgeSec: 24 * 3600 });
      expect.fail('deberia haber lanzado iat_too_old');
    } catch (err) {
      expect((err as JwtError).code).toBe('iat_too_old');
    }
  });

  it('acepta iat dentro de la ventana maxIatAgeSec', () => {
    const now = Math.floor(Date.now() / 1000);
    const token = signTestJwt(
      { sub: 'u1', email: null, role: 'vendedor', vendorKey: 'v1', iat: now - 3600, exp: now + 3600 },
      SECRET,
    );
    const decoded = verifyTestJwt(token, SECRET, { maxIatAgeSec: 24 * 3600 });
    expect(decoded.sub).toBe('u1');
  });

  it('rechaza sub vacio (invalid_claims)', () => {
    // Firma manualmente con sub="".
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
      .toString('base64')
      .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const now = Math.floor(Date.now() / 1000);
    const body = Buffer.from(
      JSON.stringify({ sub: '', email: null, role: 'vendedor', vendorKey: 'v1', iat: now, exp: now + 3600 }),
    ).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const { createHmac } = require('node:crypto') as typeof import('node:crypto');
    const sig = createHmac('sha256', SECRET).update(`${header}.${body}`).digest();
    const sigB64 = sig.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const token = `${header}.${body}.${sigB64}`;
    try {
      verifyTestJwt(token, SECRET);
      expect.fail('deberia haber lanzado invalid_claims');
    } catch (err) {
      expect((err as JwtError).code).toBe('invalid_claims');
    }
  });

  it('rechaza sub ausente (invalid_claims)', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
      .toString('base64')
      .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const now = Math.floor(Date.now() / 1000);
    const body = Buffer.from(
      JSON.stringify({ email: null, role: 'vendedor', vendorKey: 'v1', iat: now, exp: now + 3600 }),
    ).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const { createHmac } = require('node:crypto') as typeof import('node:crypto');
    const sig = createHmac('sha256', SECRET).update(`${header}.${body}`).digest();
    const sigB64 = sig.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const token = `${header}.${body}.${sigB64}`;
    try {
      verifyTestJwt(token, SECRET);
      expect.fail('deberia haber lanzado invalid_claims');
    } catch (err) {
      expect((err as JwtError).code).toBe('invalid_claims');
    }
  });

  it('rechaza role ausente (invalid_claims)', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
      .toString('base64')
      .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const now = Math.floor(Date.now() / 1000);
    const body = Buffer.from(
      JSON.stringify({ sub: 'u1', email: null, vendorKey: 'v1', iat: now, exp: now + 3600 }),
    ).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const { createHmac } = require('node:crypto') as typeof import('node:crypto');
    const sig = createHmac('sha256', SECRET).update(`${header}.${body}`).digest();
    const sigB64 = sig.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const token = `${header}.${body}.${sigB64}`;
    try {
      verifyTestJwt(token, SECRET);
      expect.fail('deberia haber lanzado invalid_claims');
    } catch (err) {
      expect((err as JwtError).code).toBe('invalid_claims');
    }
  });
});

describe('R11 §10 — HTTP integration: middleware aplica hardening', () => {
  it('401 con iss incorrecto (middleware usa AUTH_JWT_ISSUER del env)', async () => {
    const app = buildApp();
    // Default AUTH_JWT_ISSUER = 'shimano-vendedores-local'. Emitimos iss='attacker'.
    const bad = signWithClaims({ iss: 'attacker.example', aud: 'shimano-vendedores-api' });
    const res = await app.request('/catalog', { headers: bearer(bad) });
    expect(res.status).toBe(401);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe('invalid_issuer');
  });

  it('401 con aud incorrecto', async () => {
    const app = buildApp();
    const bad = signWithClaims({
      iss: 'shimano-vendedores-local',
      aud: 'otra-api.example',
    });
    const res = await app.request('/catalog', { headers: bearer(bad) });
    expect(res.status).toBe(401);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe('invalid_audience');
  });

  it('401 con exp vencido', async () => {
    const app = buildApp();
    const now = Math.floor(Date.now() / 1000);
    const expired = signWithClaims({
      iss: 'shimano-vendedores-local',
      aud: 'shimano-vendedores-api',
      iat: now - 7200,
      exp: now - 3600,
    });
    const res = await app.request('/catalog', { headers: bearer(expired) });
    expect(res.status).toBe(401);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe('expired');
  });

  it('401 cuando falta sub (sub vacio -> invalid_claims)', async () => {
    const app = buildApp();
    // Firmamos manualmente un token sin sub.
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
      .toString('base64')
      .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const now = Math.floor(Date.now() / 1000);
    const body = Buffer.from(
      JSON.stringify({
        email: null,
        role: 'vendedor',
        vendorKey: 'v1',
        iat: now,
        exp: now + 3600,
        iss: 'shimano-vendedores-local',
        aud: 'shimano-vendedores-api',
      }),
    ).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const { createHmac } = require('node:crypto') as typeof import('node:crypto');
    const sig = createHmac('sha256', TEST_SECRET).update(`${header}.${body}`).digest();
    const sigB64 = sig.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const token = `${header}.${body}.${sigB64}`;
    const res = await app.request('/catalog', { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(401);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe('invalid_claims');
  });

  it('401 cuando falta role (invalid_claims -> rechazo por defecto)', async () => {
    const app = buildApp();
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
      .toString('base64')
      .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const now = Math.floor(Date.now() / 1000);
    const body = Buffer.from(
      JSON.stringify({
        sub: 'u1',
        email: null,
        vendorKey: 'v1',
        iat: now,
        exp: now + 3600,
        iss: 'shimano-vendedores-local',
        aud: 'shimano-vendedores-api',
      }),
    ).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const { createHmac } = require('node:crypto') as typeof import('node:crypto');
    const sig = createHmac('sha256', TEST_SECRET).update(`${header}.${body}`).digest();
    const sigB64 = sig.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const token = `${header}.${body}.${sigB64}`;
    const res = await app.request('/catalog', { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(401);
    const json = (await res.json()) as { code: string };
    // role missing cae en invalid_claims (defense: no asumimos un role).
    expect(json.code).toBe('invalid_claims');
  });

  it('200 cuando iss + aud + role + sub son validos (happy path hardened)', async () => {
    const app = buildApp();
    const token = signWithClaims({
      iss: 'shimano-vendedores-local',
      aud: 'shimano-vendedores-api',
      role: 'vendedor',
      vendorKey: 'vendedor-1',
      sub: 'uid-123',
    });
    const res = await app.request('/catalog', { headers: bearer(token) });
    expect(res.status).toBe(200);
  });
});
