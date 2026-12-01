/**
 * R20 Frente A — unit tests para /api/session.
 *
 * Verifica:
 *   - POST con body invalido devuelve 400.
 *   - POST con idToken valido devuelve 204 y setea cookie HttpOnly con
 *     secure=false en dev y maxAge=3600.
 *   - DELETE siempre devuelve 204 y limpia la cookie.
 */

import { describe, it, expect } from 'vitest';
import { POST, DELETE } from '../app/api/session/route';

type HeadersLike = { get(name: string): string | null };

function makeRequest(body: unknown): import('next/server').NextRequest {
  // Minimal shim: solo necesitamos req.json(). NextRequest extiende Request.
  // Casteamos a NextRequest para el handler; en runtime Next.js inyecta la
  // version real.
  const req = {
    json: async () => body,
    headers: new Headers() as unknown as HeadersLike,
  };
  return req as unknown as import('next/server').NextRequest;
}

function parseSetCookie(headerValue: string): Record<string, string | boolean> {
  const parts = headerValue.split(';').map((s) => s.trim());
  const result: Record<string, string | boolean> = {};
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq === -1) {
      result[part.toLowerCase()] = true;
    } else {
      const k = part.slice(0, eq).toLowerCase();
      const v = part.slice(eq + 1);
      result[k] = v;
    }
  }
  return result;
}

describe('POST /api/session', () => {
  // Vitest corre con NODE_ENV=test por defecto. El handler decide `secure`
  // segun NODE_ENV==='production'. Para tests, basta con que no sea prod.
  // Si en el runner algun dia NODE_ENV fuera production, el assertion de
  // `secure` se adaptaria; por ahora validamos que *no* este seteado.

  it('devuelve 400 cuando body no es JSON', async () => {
    const req = {
      json: async () => {
        throw new Error('bad json');
      },
      headers: new Headers() as unknown as HeadersLike,
    } as unknown as import('next/server').NextRequest;
    const res = await POST(req);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe('invalid_json');
  });

  it('devuelve 400 cuando falta idToken', async () => {
    const res = await POST(makeRequest({ foo: 'bar' }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe('missing_id_token');
  });

  it('devuelve 400 cuando idToken es string vacio', async () => {
    const res = await POST(makeRequest({ idToken: '' }));
    expect(res.status).toBe(400);
  });

  it('devuelve 204 y setea cookie HttpOnly con idToken valido', async () => {
    const res = await POST(makeRequest({ idToken: 'fake-emulator-token' }));
    expect(res.status).toBe(204);
    const setCookie = res.headers.get('set-cookie');
    expect(setCookie).toBeTruthy();
    const parsed = parseSetCookie(setCookie!);
    expect(parsed.sv_token).toBe('fake-emulator-token');
    expect(parsed.httponly).toBe(true);
    expect(parsed.path).toBe('/');
    expect(parsed['max-age']).toBe('3600');
    // En dev, secure debe estar ausente (http://localhost valido).
    expect(parsed.secure).toBeUndefined();
  });
});

describe('DELETE /api/session', () => {
  it('devuelve 204 y clear cookie (maxAge=0)', async () => {
    const res = await DELETE();
    expect(res.status).toBe(204);
    const setCookie = res.headers.get('set-cookie');
    expect(setCookie).toBeTruthy();
    const parsed = parseSetCookie(setCookie!);
    expect(parsed.sv_token).toBe('');
    expect(parsed['max-age']).toBe('0');
  });
});
