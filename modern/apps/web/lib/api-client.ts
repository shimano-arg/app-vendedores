/**
 * Cliente API con auth integrada para Next.js Server Components.
 *
 * Diseño:
 *  - Los Server Components llaman `fetchApi<T>(path, { token })`.
 *  - El token se obtiene del provider de auth (Firebase Auth client-side
 *    en el navegador, serialized a cookie HttpOnly en prod).
 *  - En el scaffold NO hay flow de login real: usamos un token sintetico
 *    inyectable via header `x-dev-auth: <role>` + vendorKey en una cookie
 *    de test, pero por defecto el page no envia token y recibe 401 (que es
 *    la demo del gating funcionando).
 *
 * En prod el flujo sera:
 *   1. Usuario hace login con Firebase Auth (SDK client-side).
 *   2. On ID token refresh, el cliente envia el token al endpoint
 *      /api/session de Next.js que lo guarda en cookie HttpOnly Secure.
 *   3. Server Components leen la cookie via cookies() de next/headers y
 *      la pasan a fetchApi como Bearer.
 *
 * Ese ultimo paso NO se implementa en este scaffold porque requiere
 * firebase-admin + credenciales GCP (no permitidos, R10 Section 9).
 */

export interface FetchApiOpts {
  readonly token?: string | null;
  readonly cache?: RequestCache;
}

export interface ApiError {
  readonly status: number;
  readonly error: string;
  readonly code?: string;
}

export interface ApiResult<T> {
  readonly ok: true;
  readonly data: T;
}
export interface ApiFail {
  readonly ok: false;
  readonly error: ApiError;
}

export type ApiResponse<T> = ApiResult<T> | ApiFail;

export async function fetchApi<T>(
  path: string,
  opts: FetchApiOpts = {},
): Promise<ApiResponse<T>> {
  const base = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787';
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.token) {
    headers.Authorization = `Bearer ${opts.token}`;
  }

  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      headers,
      cache: opts.cache ?? 'no-store',
    });
  } catch (err) {
    return {
      ok: false,
      error: { status: 0, error: 'network_error', code: err instanceof Error ? err.message : 'fetch_failed' },
    };
  }

  const json = (await res.json().catch(() => ({}))) as unknown;

  if (!res.ok) {
    const j = (typeof json === 'object' && json !== null ? json : {}) as Record<string, unknown>;
    return {
      ok: false,
      error: {
        status: res.status,
        error: typeof j.error === 'string' ? j.error : 'unknown_error',
        ...(typeof j.code === 'string' ? { code: j.code } : {}),
      },
    };
  }

  return { ok: true, data: json as T };
}
