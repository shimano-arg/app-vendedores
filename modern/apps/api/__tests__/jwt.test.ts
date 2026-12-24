import { createHmac } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { signTestJwt, verifyTestJwt, JwtError, verifyFirebaseIdToken } from '../src/auth/jwt';

const SECRET = 'unit-test-secret-xxxxxxxxxxxxxxxxxxxxxxxxxxxxx';

describe('verifyTestJwt', () => {
  it('round-trip devuelve el payload original', () => {
    const token = signTestJwt(
      { sub: 'u1', email: 'u1@example.test', role: 'vendedor', vendorKey: 'vk-1' },
      SECRET,
    );
    const decoded = verifyTestJwt(token, SECRET);
    expect(decoded.sub).toBe('u1');
    expect(decoded.role).toBe('vendedor');
    expect(decoded.vendorKey).toBe('vk-1');
    expect(decoded.email).toBe('u1@example.test');
    expect(decoded.exp).toBeGreaterThan(decoded.iat);
  });

  it('acepta vendorKey=null (admin)', () => {
    const token = signTestJwt(
      { sub: 'admin', email: null, role: 'admin', vendorKey: null },
      SECRET,
    );
    const decoded = verifyTestJwt(token, SECRET);
    expect(decoded.vendorKey).toBeNull();
    expect(decoded.email).toBeNull();
  });

  it('rechaza secret distinto', () => {
    const token = signTestJwt(
      { sub: 'u1', email: null, role: 'vendedor', vendorKey: 'v1' },
      SECRET,
    );
    expect(() => verifyTestJwt(token, 'otro-secret-xxxxxxxxxxxxxxxxxxxxxxxxxx')).toThrow(JwtError);
  });

  it('rechaza token con firma tampered', () => {
    const token = signTestJwt(
      { sub: 'u1', email: null, role: 'vendedor', vendorKey: 'v1' },
      SECRET,
    );
    const parts = token.split('.');
    // Flip 4 chars del medio de la firma para garantizar tampering detectable.
    const sig = parts[2] ?? '';
    const mid = Math.max(0, Math.floor(sig.length / 2) - 2);
    const flip = (c: string) => (c === 'A' ? 'B' : 'A');
    const tamperedSig =
      sig.slice(0, mid) +
      flip(sig[mid] ?? 'A') +
      flip(sig[mid + 1] ?? 'A') +
      flip(sig[mid + 2] ?? 'A') +
      flip(sig[mid + 3] ?? 'A') +
      sig.slice(mid + 4);
    const tampered = `${parts[0]}.${parts[1]}.${tamperedSig}`;
    expect(() => verifyTestJwt(tampered, SECRET)).toThrow(JwtError);
  });

  it('rechaza malformed (solo 2 partes)', () => {
    expect(() => verifyTestJwt('aaa.bbb', SECRET)).toThrow(JwtError);
  });

  it('rechaza rol invalido', () => {
    // Firmamos manualmente con role=root (no permitido).
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
      .toString('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    const now = Math.floor(Date.now() / 1000);
    const body = Buffer.from(
      JSON.stringify({ sub: 'x', email: null, role: 'root', vendorKey: null, iat: now, exp: now + 3600 }),
    )
      .toString('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    // Firma correcta pero claims invalidas (createHmac importado arriba, R13 §8).
    const sig = createHmac('sha256', SECRET).update(`${header}.${body}`).digest();
    const sigB64 = sig.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const token = `${header}.${body}.${sigB64}`;
    expect(() => verifyTestJwt(token, SECRET)).toThrow(JwtError);
  });

  it('rechaza expirado', () => {
    const now = Math.floor(Date.now() / 1000);
    const token = signTestJwt(
      { sub: 'x', email: null, role: 'vendedor', vendorKey: 'v1', iat: now - 7200, exp: now - 3600 },
      SECRET,
    );
    try {
      verifyTestJwt(token, SECRET);
      expect.fail('deberia haber lanzado');
    } catch (err) {
      expect(err).toBeInstanceOf(JwtError);
      expect((err as JwtError).code).toBe('expired');
    }
  });
});

describe('verifyFirebaseIdToken (stub)', () => {
  it('lanza JwtError documentando que firebase-admin no esta instalado', async () => {
    await expect(verifyFirebaseIdToken('whatever')).rejects.toThrow(JwtError);
  });
});
