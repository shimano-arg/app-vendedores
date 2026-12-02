/**
 * R22 Frente A §6 — Fake SAP Service Layer.
 *
 * Servidor simulado SL (sin HTTP real) que implementa el subconjunto que el
 * adapter productivo consume: Login, POST /Quotations, GET /Quotations?$filter.
 *
 * Diseno:
 *   - NO levanta HTTP: expone un `fetch`-compatible handler que el adapter
 *     puede inyectar via `fetchImpl`. Evita puertos, flakiness y simplifica
 *     tests deterministicos.
 *   - Estado in-memory: cookies emitidas, SQs creadas por NumAtCard, DocEntry
 *     auto-incremental.
 *   - Modos degradados forzables: timeout, ambiguous (2xx sin body), 401,
 *     500. Un solo-shot por flag `forceNext`.
 *
 * Uso:
 *   const fake = createFakeSapSl({ baseUrl: 'https://sap.fake' });
 *   const adapter = createRealSapAdapter({
 *     mode: 'real',
 *     enabled: true,
 *     baseUrl: fake.baseUrl,
 *     companyDb: 'SBO_TEST',
 *     userName: 'u',
 *     password: 'p',
 *     fetchImpl: fake.fetch,
 *   });
 */

export interface FakeSapSlOptions {
  readonly baseUrl?: string;
  /** Vida de la session en ms. Default 30 min. 0 = nunca expira. */
  readonly sessionTtlMs?: number;
  /** Credencial valida (solo match exacto). */
  readonly validUser?: string;
  readonly validPassword?: string;
  readonly validCompanyDb?: string;
}

export type ForceTarget = 'login' | 'quotations_get' | 'quotations_post' | 'any';

export type ForceMode =
  | { kind: 'ok'; target?: ForceTarget }
  | { kind: 'timeout'; target?: ForceTarget }
  | { kind: 'ambiguous_no_body'; target?: ForceTarget }
  | { kind: 'http_401'; target?: ForceTarget }
  | { kind: 'http_500'; target?: ForceTarget }
  | { kind: 'ambiguous_but_created'; delayMs?: number; target?: ForceTarget };

export interface FakeSapSl {
  readonly baseUrl: string;
  /** Fetch-compatible handler para inyectar como fetchImpl del adapter. */
  readonly fetch: typeof fetch;
  /** Fuerza el proximo request a comportarse de cierta manera. One-shot. */
  forceNext(mode: ForceMode): void;
  /** Introspeccion para tests. */
  introspect(): {
    loginCount: number;
    quotationsPostCount: number;
    quotationsGetCount: number;
    quotationsCreated: number;
    activeCookies: number;
    createdByNumAtCard: Record<string, { DocEntry: number; DocNum: number }>;
  };
  /** Limpia estado (SQs, sessions, forceNext). */
  reset(): void;
  /** Invalida todas las sessions activas (simula logout global). */
  expireAllSessions(): void;
}

interface Session {
  readonly cookie: string;
  readonly expiresAt: number;
}

interface CreatedSq {
  readonly DocEntry: number;
  readonly DocNum: number;
  readonly NumAtCard: string;
  readonly body: Record<string, unknown>;
}

export function createFakeSapSl(opts: FakeSapSlOptions = {}): FakeSapSl {
  const baseUrl = (opts.baseUrl ?? 'https://sap-fake.invalid').replace(/\/+$/, '');
  const sessionTtlMs = opts.sessionTtlMs ?? 30 * 60_000;
  const validUser = opts.validUser ?? 'u';
  const validPassword = opts.validPassword ?? 'p';
  const validCompanyDb = opts.validCompanyDb ?? 'SBO_TEST';

  const sessions = new Map<string, Session>();
  const quotationsByNumAtCard = new Map<string, CreatedSq>();
  let nextDocEntry = 10_000;
  let nextDocNum = 500_000;
  let loginCount = 0;
  let quotationsPostCount = 0;
  let quotationsGetCount = 0;
  let forceNext: ForceMode | null = null;

  function newSession(): Session {
    const token = `B1S-${Math.random().toString(36).slice(2, 14)}-${Date.now().toString(36)}`;
    const cookie = `B1SESSION=${token}`;
    const expiresAt = sessionTtlMs > 0 ? Date.now() + sessionTtlMs : Number.MAX_SAFE_INTEGER;
    const s: Session = { cookie, expiresAt };
    sessions.set(cookie, s);
    return s;
  }

  function validateSession(cookieHeader: string | null): boolean {
    if (!cookieHeader) return false;
    // Extract B1SESSION=... from header (may contain other cookies).
    const m = cookieHeader.match(/B1SESSION=[^;\s]+/);
    if (!m) return false;
    const cookie = m[0];
    const s = sessions.get(cookie);
    if (!s) return false;
    if (s.expiresAt < Date.now()) {
      sessions.delete(cookie);
      return false;
    }
    return true;
  }

  function consumeForce(scope: ForceTarget): ForceMode | null {
    const f = forceNext;
    if (!f) return null;
    const t = f.target ?? 'any';
    if (t === 'any' || t === scope) {
      forceNext = null;
      return f;
    }
    // No consumimos: aplica a otro endpoint.
    return null;
  }

  async function handleLogin(init: RequestInit | undefined): Promise<Response> {
    loginCount += 1;
    const force = consumeForce('login');
    if (force?.kind === 'timeout') {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      });
    }
    if (force?.kind === 'http_500') {
      return new Response(JSON.stringify({ error: 'login_500' }), { status: 500 });
    }

    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (
      body.UserName !== validUser ||
      body.Password !== validPassword ||
      body.CompanyDB !== validCompanyDb
    ) {
      return new Response(JSON.stringify({ error: { message: 'invalid_credentials' } }), {
        status: 401,
      });
    }
    const s = newSession();
    return new Response(
      JSON.stringify({ SessionId: s.cookie.replace('B1SESSION=', ''), Version: '920300' }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'set-cookie': `${s.cookie}; HttpOnly; Path=/`,
        },
      },
    );
  }

  function getCookieHeader(init: RequestInit | undefined): string | null {
    const h = init?.headers;
    if (!h) return null;
    if (h instanceof Headers) return h.get('cookie');
    if (Array.isArray(h)) {
      const found = h.find((entry) => (entry[0] ?? '').toLowerCase() === 'cookie');
      return found ? (found[1] ?? null) : null;
    }
    const rec = h as Record<string, string>;
    return rec.Cookie ?? rec.cookie ?? null;
  }

  async function handleQuotationsGet(url: URL, init: RequestInit | undefined): Promise<Response> {
    quotationsGetCount += 1;
    const force = consumeForce('quotations_get');
    if (force?.kind === 'http_401') {
      return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
    }
    if (force?.kind === 'http_500') {
      return new Response(JSON.stringify({ error: 'oops' }), { status: 500 });
    }
    const cookie = getCookieHeader(init);
    if (!validateSession(cookie)) {
      return new Response(JSON.stringify({ error: 'session_invalid' }), { status: 401 });
    }
    const filter = url.searchParams.get('$filter') ?? '';
    const m = filter.match(/NumAtCard\s+eq\s+'([^']+)'/);
    if (!m) {
      return new Response(JSON.stringify({ value: [] }), { status: 200 });
    }
    const key = m[1]!;
    const existing = quotationsByNumAtCard.get(key);
    if (!existing) {
      return new Response(JSON.stringify({ value: [] }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        value: [
          {
            DocEntry: existing.DocEntry,
            DocNum: existing.DocNum,
            NumAtCard: existing.NumAtCard,
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }

  async function handleQuotationsPost(init: RequestInit | undefined): Promise<Response> {
    quotationsPostCount += 1;
    const force = consumeForce('quotations_post');
    if (force?.kind === 'timeout') {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      });
    }
    if (force?.kind === 'http_500') {
      return new Response(JSON.stringify({ error: 'oops' }), { status: 500 });
    }
    if (force?.kind === 'http_401') {
      return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
    }
    const cookie = getCookieHeader(init);
    if (!validateSession(cookie)) {
      return new Response(JSON.stringify({ error: 'session_invalid' }), { status: 401 });
    }
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (typeof body.NumAtCard !== 'string' || body.NumAtCard.length === 0) {
      return new Response(
        JSON.stringify({ error: { message: 'missing_NumAtCard' } }),
        { status: 400 },
      );
    }
    if (typeof body.CardCode !== 'string' || body.CardCode.length === 0) {
      return new Response(
        JSON.stringify({ error: { message: 'missing_CardCode' } }),
        { status: 400 },
      );
    }
    if (!Array.isArray(body.DocumentLines) || body.DocumentLines.length === 0) {
      return new Response(
        JSON.stringify({ error: { message: 'missing_DocumentLines' } }),
        { status: 400 },
      );
    }
    // NumAtCard UNIQUE: SAP SL rechazaria con 400 / nosotros tambien.
    const prev = quotationsByNumAtCard.get(body.NumAtCard);
    if (prev) {
      return new Response(
        JSON.stringify({
          error: { message: 'NumAtCard_duplicate', existing: { DocEntry: prev.DocEntry, DocNum: prev.DocNum } },
        }),
        { status: 400 },
      );
    }
    const DocEntry = nextDocEntry++;
    const DocNum = nextDocNum++;
    const created: CreatedSq = {
      DocEntry,
      DocNum,
      NumAtCard: body.NumAtCard,
      body,
    };
    quotationsByNumAtCard.set(body.NumAtCard, created);

    // Modo "ambiguous_but_created": SAP guarda pero el cliente no recibe body claro.
    // Si hay delay y el signal aborta antes, lanzar AbortError para match con
    // timeout del adapter (el SQ queda creado = el proximo retry lo detecta por NumAtCard).
    if (force?.kind === 'ambiguous_but_created') {
      if (force.delayMs && force.delayMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const signal = init?.signal;
          const t = setTimeout(() => resolve(), force.delayMs);
          signal?.addEventListener('abort', () => {
            clearTimeout(t);
            reject(new DOMException('aborted', 'AbortError'));
          });
        });
      }
      return new Response('', { status: 200 });
    }
    if (force?.kind === 'ambiguous_no_body') {
      return new Response('', { status: 200 });
    }
    return new Response(
      JSON.stringify({
        DocEntry,
        DocNum,
        NumAtCard: body.NumAtCard,
        CardCode: body.CardCode,
      }),
      { status: 201, headers: { 'content-type': 'application/json' } },
    );
  }

  const fetchImpl: typeof fetch = (async (input: Request | string | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    const url = new URL(urlStr);
    const path = url.pathname;
    const method = (init?.method ?? 'GET').toUpperCase();
    if (path === '/b1s/v1/Login' && method === 'POST') {
      return handleLogin(init);
    }
    if (path === '/b1s/v1/Quotations' && method === 'POST') {
      return handleQuotationsPost(init);
    }
    if (path === '/b1s/v1/Quotations' && method === 'GET') {
      return handleQuotationsGet(url, init);
    }
    if (path === '/b1s/v1/Logout' && method === 'POST') {
      return new Response('', { status: 204 });
    }
    return new Response(JSON.stringify({ error: 'not_found', path }), { status: 404 });
  }) as typeof fetch;

  return {
    baseUrl,
    fetch: fetchImpl,
    forceNext(mode: ForceMode): void {
      forceNext = mode;
    },
    introspect() {
      const createdByNumAtCard: Record<string, { DocEntry: number; DocNum: number }> = {};
      for (const [k, v] of quotationsByNumAtCard) {
        createdByNumAtCard[k] = { DocEntry: v.DocEntry, DocNum: v.DocNum };
      }
      return {
        loginCount,
        quotationsPostCount,
        quotationsGetCount,
        quotationsCreated: quotationsByNumAtCard.size,
        activeCookies: sessions.size,
        createdByNumAtCard,
      };
    },
    reset(): void {
      sessions.clear();
      quotationsByNumAtCard.clear();
      loginCount = 0;
      quotationsPostCount = 0;
      quotationsGetCount = 0;
      nextDocEntry = 10_000;
      nextDocNum = 500_000;
      forceNext = null;
    },
    expireAllSessions(): void {
      sessions.clear();
    },
  };
}
