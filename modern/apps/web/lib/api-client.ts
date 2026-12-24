/**
 * Cliente API con auth integrada para Next.js Server Components y Server Actions.
 *
 * Diseño:
 *  - Los Server Components llaman `fetchApi<T>(path, { token })`.
 *  - Los Server Actions llaman `mutateApi<T>(path, { method, body, token })`.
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

export interface MutateApiOpts {
  readonly method?: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly body?: unknown;
  readonly token?: string | null;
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

function getBaseUrl(): string {
  return process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787';
}

async function parseJson(res: Response): Promise<unknown> {
  return res.json().catch(() => ({}));
}

function buildFail(res: Response, json: unknown): ApiFail {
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

export async function fetchApi<T>(
  path: string,
  opts: FetchApiOpts = {},
): Promise<ApiResponse<T>> {
  const base = getBaseUrl();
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

  const json = await parseJson(res);

  if (!res.ok) {
    return buildFail(res, json);
  }

  return { ok: true, data: json as T };
}

/**
 * Wrapper para mutaciones (POST/PUT/PATCH/DELETE) desde Server Actions.
 *
 * Mismas reglas de auth que fetchApi: el caller propaga el token Bearer.
 * Si body viene, lo serializa como JSON. Si viene vacio/undefined, no
 * envia Content-Type (ej. DELETE sin cuerpo).
 */
export async function mutateApi<T>(
  path: string,
  opts: MutateApiOpts = {},
): Promise<ApiResponse<T>> {
  const base = getBaseUrl();
  const headers: Record<string, string> = { Accept: 'application/json' };
  const method = opts.method ?? 'POST';
  if (opts.token) {
    headers.Authorization = `Bearer ${opts.token}`;
  }
  const hasBody = opts.body !== undefined && opts.body !== null;
  if (hasBody) {
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      method,
      headers,
      body: hasBody ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store',
    });
  } catch (err) {
    return {
      ok: false,
      error: { status: 0, error: 'network_error', code: err instanceof Error ? err.message : 'fetch_failed' },
    };
  }

  const json = await parseJson(res);

  if (!res.ok) {
    return buildFail(res, json);
  }

  return { ok: true, data: json as T };
}
