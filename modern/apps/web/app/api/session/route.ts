/**
 * R20 Frente A — POST /api/session + DELETE /api/session.
 *
 * Endpoints server-side (Route Handlers de Next.js, runtime nodejs).
 *
 *  POST  /api/session
 *    body: { idToken: string }
 *    accion: setear cookie HttpOnly `sv_token` con el idToken.
 *    response: 204 si OK, 400 si body invalido.
 *
 *  DELETE /api/session
 *    accion: limpiar cookie `sv_token`.
 *    response: 204 siempre (idempotente).
 *
 * El middleware edge (middleware.ts) consume esta cookie para gatear
 * rutas protegidas. El Hono API usa el token (header Authorization) para
 * autenticar las requests contra /api/*.
 *
 * NOTA de seguridad:
 *   - El endpoint NO verifica el idToken aqui (requiere firebase-admin,
 *     no disponible en este scaffold). El middleware Edge solo chequea
 *     presencia; el API Hono valida la firma.
 *   - En staging local (AUTH_MODE=emulator), el middleware Hono dev
 *     parsea el token sin verificar firma (ver auth-dev.ts).
 *   - En prod futuro, agregar verifyIdToken contra firebase-admin y
 *     rechazar si expira o no es trusted issuer.
 *   - NO logueamos el idToken ni partes del mismo.
 */

import { NextResponse, type NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const COOKIE_NAME = 'sv_token';
const COOKIE_MAX_AGE_SECONDS = 60 * 60; // 1h, consistente con exp del emulator.

interface SessionBody {
  readonly idToken?: unknown;
}

function isNonEmptyString(x: unknown): x is string {
  return typeof x === 'string' && x.length > 0;
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  let body: SessionBody;
  try {
    body = (await req.json()) as SessionBody;
  } catch {
    return NextResponse.json(
      { error: 'bad_request', code: 'invalid_json' },
      { status: 400 },
    );
  }
  if (!isNonEmptyString(body.idToken)) {
    return NextResponse.json(
      { error: 'bad_request', code: 'missing_id_token' },
      { status: 400 },
    );
  }
  const res = new NextResponse(null, { status: 204 });
  // En staging local, secure=false; en prod siempre true.
  const isProd = process.env.NODE_ENV === 'production';
  res.cookies.set({
    name: COOKIE_NAME,
    value: body.idToken,
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    path: '/',
    maxAge: COOKIE_MAX_AGE_SECONDS,
  });
  return res;
}

export async function DELETE(): Promise<NextResponse> {
  const res = new NextResponse(null, { status: 204 });
  res.cookies.set({
    name: COOKIE_NAME,
    value: '',
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 0,
  });
  return res;
}
