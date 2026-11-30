/**
 * Verificador JWT portable, zero-deps (usa crypto de Node).
 *
 * Objetivo: soportar dos modos sin acoplar codigo a Firebase:
 *
 * 1. "test"      -> HS256 con secret compartido (AUTH_JWT_SECRET).
 *                   Usado por los tests de integracion con tokens sintéticos.
 *                   Sin dependencias externas: `crypto` nativo.
 *
 * 2. "firebase"  -> Enganche documentado para `firebase-admin` en prod:
 *                      import { getAuth } from 'firebase-admin/auth';
 *                      const decoded = await getAuth().verifyIdToken(token);
 *                   NO esta activo en este scaffold porque:
 *                      - No se instalan deps cloud (R10 Section 9).
 *                      - No hay credenciales de service account (sin secretos).
 *                      - No se hace deploy (restriccion explicita).
 *                   Al activar en staging: setear AUTH_PROVIDER=firebase +
 *                   cargar credenciales via GOOGLE_APPLICATION_CREDENTIALS.
 *
 * Contrato: sea cual sea el modo, el middleware obtiene siempre el mismo
 * shape `DecodedToken` para que el resto del codigo no cambie.
 *
 * Claims esperados (alineados con custom claims de Firebase Auth usados
 * hoy en app-vendedores):
 *   - sub: uid (Firebase uid o id sintético).
 *   - email: opcional.
 *   - role: 'admin' | 'vendedor' | 'reader' | 'vde'.
 *   - vendorKey: null para admin; string para vendedores/VDE.
 *   - iss: issuer esperado (R11 §10).
 *   - aud: audience esperado (R11 §10).
 *
 * Hardening R11 §10 (2026-11-30):
 *   - Verify `iss` match expected.
 *   - Verify `aud` match expected.
 *   - Verify `exp` not expired.
 *   - Verify `iat` not in the future AND <= maxIatAgeSec past.
 *   - Verify `sub` non-empty string.
 *   - Verify `role` in whitelist (role carga desde claims, NUNCA del body).
 *   - Rechazo por defecto si cualquier verify falla.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

export type UserRole = 'admin' | 'vendedor' | 'reader' | 'vde';

export interface DecodedToken {
  readonly sub: string;
  readonly email: string | null;
  readonly role: UserRole;
  readonly vendorKey: string | null;
  readonly iat: number;
  readonly exp: number;
  readonly iss?: string;
  readonly aud?: string;
}

export interface JwtVerifyError {
  readonly code:
    | 'missing_token'
    | 'malformed_token'
    | 'invalid_signature'
    | 'expired'
    | 'not_yet_valid'
    | 'iat_too_old'
    | 'invalid_issuer'
    | 'invalid_audience'
    | 'invalid_claims';
  readonly message: string;
}

/**
 * Opciones de verificacion del JWT (R11 §10).
 *
 * Default `allowMissing*` = true mantiene back-compat con tokens que NO
 * llevan iss/aud (firmados por versiones viejas del helper o tests legacy).
 * El modo estricto (allowMissing=false) se usa cuando se setea `expectedIssuer`/
 * `expectedAudience` y uno quiere que la ausencia del claim tambien falle.
 */
export interface JwtVerifyOptions {
  readonly expectedIssuer?: string;
  readonly expectedAudience?: string;
  readonly maxIatAgeSec?: number;
  readonly allowMissingIss?: boolean;
  readonly allowMissingAud?: boolean;
  /**
   * Tolerancia clock skew (segundos) para iat y exp. Default 60.
   */
  readonly clockSkewSec?: number;
}

export class JwtError extends Error {
  readonly code: JwtVerifyError['code'];
  constructor(err: JwtVerifyError) {
    super(err.message);
    this.code = err.code;
    this.name = 'JwtError';
  }
}

const VALID_ROLES: readonly UserRole[] = ['admin', 'vendedor', 'reader', 'vde'];

function base64UrlDecode(input: string): Buffer {
  const pad = input.length % 4 === 0 ? '' : '='.repeat(4 - (input.length % 4));
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/') + pad;
  return Buffer.from(b64, 'base64');
}

function base64UrlEncode(input: Buffer): string {
  return input
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

/**
 * Firma un JWT HS256 sinteticamente. Uso: tests y dev local.
 * NUNCA debe exponerse en prod: en prod se usa Firebase Admin.
 *
 * Acepta opcionalmente `iss` y `aud` en el payload para que los tests de R11 §10
 * puedan emitir tokens con/ sin esos claims.
 */
export function signTestJwt(
  payload: Omit<DecodedToken, 'iat' | 'exp'> & Partial<Pick<DecodedToken, 'iat' | 'exp'>>,
  secret: string,
  opts: { expiresInSec?: number } = {},
): string {
  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const body: Record<string, unknown> = {
    sub: payload.sub,
    email: payload.email,
    role: payload.role,
    vendorKey: payload.vendorKey,
    iat: payload.iat ?? now,
    exp: payload.exp ?? now + (opts.expiresInSec ?? 3600),
  };
  if (payload.iss !== undefined) body.iss = payload.iss;
  if (payload.aud !== undefined) body.aud = payload.aud;
  const headerB64 = base64UrlEncode(Buffer.from(JSON.stringify(header)));
  const bodyB64 = base64UrlEncode(Buffer.from(JSON.stringify(body)));
  const sig = createHmac('sha256', secret)
    .update(`${headerB64}.${bodyB64}`)
    .digest();
  const sigB64 = base64UrlEncode(sig);
  return `${headerB64}.${bodyB64}.${sigB64}`;
}

/**
 * Verifica un JWT HS256 sintético. Devuelve el payload decoded.
 * Lanza JwtError con code tipado si falla.
 *
 * Signature back-compat: `verifyTestJwt(token, secret)` sigue funcionando
 * (no verifica iss/aud/iat_age). Para R11 §10 pasar `JwtVerifyOptions`.
 */
export function verifyTestJwt(
  token: string,
  secret: string,
  options: JwtVerifyOptions = {},
): DecodedToken {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new JwtError({ code: 'malformed_token', message: 'esperado header.payload.sig' });
  }
  const [headerB64, bodyB64, sigB64] = parts as [string, string, string];

  const expectedSig = createHmac('sha256', secret)
    .update(`${headerB64}.${bodyB64}`)
    .digest();
  const providedSig = base64UrlDecode(sigB64);
  if (
    providedSig.length !== expectedSig.length ||
    !timingSafeEqual(providedSig, expectedSig)
  ) {
    throw new JwtError({ code: 'invalid_signature', message: 'firma HMAC no coincide' });
  }

  let body: unknown;
  try {
    body = JSON.parse(base64UrlDecode(bodyB64).toString('utf-8'));
  } catch {
    throw new JwtError({ code: 'malformed_token', message: 'payload JSON invalido' });
  }

  if (typeof body !== 'object' || body === null) {
    throw new JwtError({ code: 'invalid_claims', message: 'payload no es objeto' });
  }
  const b = body as Record<string, unknown>;

  // --- Claims obligatorios ---
  const sub = typeof b.sub === 'string' && b.sub.length > 0 ? b.sub : null;
  const role = typeof b.role === 'string' && (VALID_ROLES as readonly string[]).includes(b.role)
    ? (b.role as UserRole)
    : null;
  const vendorKey =
    b.vendorKey === null ? null : typeof b.vendorKey === 'string' ? b.vendorKey : undefined;
  const email = b.email === null ? null : typeof b.email === 'string' ? b.email : undefined;
  const iat = typeof b.iat === 'number' ? b.iat : null;
  const exp = typeof b.exp === 'number' ? b.exp : null;
  const iss = typeof b.iss === 'string' ? b.iss : undefined;
  const aud = typeof b.aud === 'string' ? b.aud : undefined;

  if (!sub || !role || vendorKey === undefined || email === undefined || iat === null || exp === null) {
    throw new JwtError({
      code: 'invalid_claims',
      message: 'faltan claims: sub/role/vendorKey/email/iat/exp',
    });
  }

  // --- Tiempo: exp, iat futuro, iat demasiado viejo (R11 §10) ---
  const now = Math.floor(Date.now() / 1000);
  const skew = options.clockSkewSec ?? 60;
  if (exp < now) {
    throw new JwtError({ code: 'expired', message: 'token expirado' });
  }
  if (iat > now + skew) {
    throw new JwtError({ code: 'not_yet_valid', message: 'iat en el futuro' });
  }
  if (options.maxIatAgeSec !== undefined && iat < now - options.maxIatAgeSec) {
    throw new JwtError({
      code: 'iat_too_old',
      message: `iat anterior a ${options.maxIatAgeSec}s (R11 §10)`,
    });
  }

  // --- Issuer / Audience (R11 §10) ---
  if (options.expectedIssuer !== undefined) {
    if (iss === undefined) {
      if (!options.allowMissingIss) {
        throw new JwtError({ code: 'invalid_issuer', message: 'claim iss ausente' });
      }
    } else if (iss !== options.expectedIssuer) {
      throw new JwtError({ code: 'invalid_issuer', message: 'iss no coincide con esperado' });
    }
  }
  if (options.expectedAudience !== undefined) {
    if (aud === undefined) {
      if (!options.allowMissingAud) {
        throw new JwtError({ code: 'invalid_audience', message: 'claim aud ausente' });
      }
    } else if (aud !== options.expectedAudience) {
      throw new JwtError({ code: 'invalid_audience', message: 'aud no coincide con esperado' });
    }
  }

  const out: DecodedToken = {
    sub,
    email,
    role,
    vendorKey,
    iat,
    exp,
    ...(iss !== undefined ? { iss } : {}),
    ...(aud !== undefined ? { aud } : {}),
  };
  return out;
}

/**
 * Stub documentado del path Firebase.
 * No se ejecuta en el scaffold: devuelve un error explicito que indica
 * que hay que instalar firebase-admin y cargar credenciales.
 *
 * Al activar en staging (R11 §10 completo):
 *   1. pnpm add firebase-admin --filter @shimano/api
 *   2. Reemplazar este body por:
 *        import { getAuth } from 'firebase-admin/auth';
 *        // checkRevoked=true + verifica iss/aud/exp/sub internamente.
 *        const decoded = await getAuth().verifyIdToken(token, true);
 *        if (decoded.iss !== `https://securetoken.google.com/${PROJECT_ID}`) {
 *          throw new JwtError({ code: 'invalid_issuer', message: 'iss mismatch' });
 *        }
 *        if (decoded.aud !== PROJECT_ID) {
 *          throw new JwtError({ code: 'invalid_audience', message: 'aud mismatch' });
 *        }
 *        return mapFirebaseClaimsToDecoded(decoded);  // lee role + vendorKey DE CUSTOM CLAIMS
 *   3. Setear AUTH_PROVIDER=firebase en env del servicio.
 *   4. Montar GOOGLE_APPLICATION_CREDENTIALS como secret file.
 *
 * NUNCA leer role/vendorKey de headers o body: cargar siempre desde claims.
 */
export async function verifyFirebaseIdToken(
  _token: string,
  _options: JwtVerifyOptions = {},
): Promise<DecodedToken> {
  throw new JwtError({
    code: 'invalid_signature',
    message:
      'firebase-admin no instalado en scaffold. Activar en staging con AUTH_PROVIDER=firebase.',
  });
}
