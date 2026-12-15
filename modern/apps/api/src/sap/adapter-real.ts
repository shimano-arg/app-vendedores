import {
  createMockSapAdapter,
  type SapAdapter,
  type SapAdapterInput,
  type SapAdapterResponse,
  type SapSimulationMode,
} from './adapter.js';

/**
 * R22 Frente A §5 — Adapter SAP alineado con el ESCRITOR PRODUCTIVO vigente.
 *
 * El escritor productivo unico vive en `functions/core/auto-send-sap-core.js`
 * (ver docs/archive/r17-r24/R22_SAP_ESCRITOR_CONTRATO_VIGENTE.md). Este adapter NUNCA lo reemplaza;
 * reproduce su contrato para que el outbox-worker nuevo pueda certificar
 * paridad de shape + idempotencia sin tocar SAP productivo.
 *
 * Contrato R22 (reemplaza al "contrato R20" documentado en R21_SAP_ESCRITOR_CONTRATO.md):
 *   - Endpoint: POST `/b1s/v1/Quotations` (Sales Quotation, SQ) — NO `/Orders`.
 *     Las confirmaciones CRM nunca se transforman en Sales Orders aqui.
 *   - Auth: POST `/b1s/v1/Login` -> cookie `B1SESSION`. Las llamadas siguientes
 *     envian `Cookie: B1SESSION=<token>`. Expiracion -> 401 -> re-login.
 *   - Idempotencia: canal `NumAtCard = <idempotencyKey>` (identificador estable
 *     compatible legacy, ver `auto-send-sap-core.js` v1006). NO se envia header
 *     `U-IDempotencyKey` (el escritor productivo tampoco lo hace).
 *   - Pre-check: GET `/b1s/v1/Quotations?$filter=NumAtCard eq '<key>'&$top=1`
 *     antes de POST, para reconciliar si una llamada previa quedo ambigua y
 *     SAP si creo la SQ. Si existe, se devuelve `duplicate: true` con el
 *     DocNum/DocEntry existentes.
 *   - Payload (match legacy auto-send-sap-core.js:306-320):
 *       { CardCode, SalesPersonCode, DocumentLines:[{ItemCode, Quantity,
 *         WarehouseCode, Price?, DiscountPercent?}], U_AppOrderId,
 *         U_AppBatchId, U_AppOrigen, NumAtCard }
 *   - Timeout: AbortController, default 30s (prod legacy usa 90s; conservador aqui).
 *
 * Modos:
 *   - 'mock'      -> delega al mock R18 (sin HTTP, sin pre-check).
 *   - 'real-stub' -> valida el SHAPE del payload pero no hace HTTP.
 *   - 'real'      -> HTTP contra SAP SL (login + pre-check + POST).
 *
 * Kill switch:
 *   - SAP_ADAPTER_ENABLED default OFF. En 'real' con enabled=false el adapter
 *     devuelve `ambiguous` sin tocar nada (worker en standby).
 *
 * NO toca el escritor productivo. NO envia a SAP real sin opt-in explicito.
 */

export type SapAdapterMode = 'mock' | 'real-stub' | 'real';

export interface RealAdapterOptions {
  readonly mode?: SapAdapterMode;
  readonly defaultMockMode?: SapSimulationMode;
  readonly baseUrl?: string;
  readonly companyDb?: string;
  readonly userName?: string;
  readonly password?: string;
  /** Kill switch R20/R22. Default OFF. */
  readonly enabled?: boolean;
  /** Timeout HTTP (ms) para el modo 'real'. Default 30s. */
  readonly requestTimeoutMs?: number;
  /** HTTP fetcher inyectable para tests. Default: global fetch. */
  readonly fetchImpl?: typeof fetch;
  /**
   * Endpoint override para pedidos. Default `/b1s/v1/Quotations` (match
   * escritor productivo). Permite tests tocar la ruta sin reescribir
   * resolveEndpoint.
   */
  readonly quotationsPath?: string;
  readonly loginPath?: string;
}

export interface SapAdapterRealIntrospect {
  readonly kind: 'mock' | 'real-stub' | 'real';
  readonly mode: SapAdapterMode;
  readonly enabled: boolean;
  readonly contractVersion: string;
  readonly sentCount: number;
  readonly killSwitchHits: number;
  readonly loginCount: number;
  readonly preCheckHits: number;
  readonly preCheckMatches: number;
  readonly sessionExpiredReloginCount: number;
}

export interface SapAdapterReal extends SapAdapter {
  readonly kind: 'mock';
  introspect(): SapAdapterRealIntrospect;
}

const CONTRACT_VERSION = 'r22-frente-a-v1';
const DEFAULT_QUOTATIONS_PATH = '/b1s/v1/Quotations';
const DEFAULT_LOGIN_PATH = '/b1s/v1/Login';

/** Lee kill switch del env. Default OFF (solo true cuando === 'true'). */
function resolveEnabled(explicit?: boolean): boolean {
  if (typeof explicit === 'boolean') return explicit;
  return process.env.SAP_ADAPTER_ENABLED === 'true';
}

function resolveMode(explicit?: SapAdapterMode): SapAdapterMode {
  if (explicit) return explicit;
  const env = process.env.SAP_ADAPTER_MODE;
  if (env === 'real') return 'real';
  if (env === 'real-stub') return 'real-stub';
  return 'mock';
}

/**
 * Extrae B1SESSION del header Set-Cookie. Match sap-sl-client.js:27-36.
 * Soporta el caso donde fetch combina multiples set-cookie en un solo string
 * separado por `, ` (Response.headers.get('set-cookie') en Node fetch).
 */
export function extractB1Session(setCookie: string | null | undefined): string {
  if (!setCookie) return '';
  const parts = setCookie.split(/,\s*(?=[A-Za-z])/);
  const wanted: string[] = [];
  for (const p of parts) {
    const m = p.match(/(B1SESSION|ROUTEID)=([^;]+)/);
    if (m) wanted.push(`${m[1]}=${m[2]}`);
  }
  return wanted.join('; ');
}

/**
 * Valida que el payload tenga el shape legacy esperado por auto-send-sap-core.
 * Retorna error si falta un campo obligatorio.
 */
function validateQuotationShape(payload: unknown): { ok: true } | { ok: false; reason: string } {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, reason: 'payload_not_object' };
  }
  const p = payload as Record<string, unknown>;
  if (typeof p.CardCode !== 'string' || p.CardCode.length === 0) {
    return { ok: false, reason: 'missing_CardCode' };
  }
  if (!Array.isArray(p.DocumentLines) || p.DocumentLines.length === 0) {
    return { ok: false, reason: 'missing_DocumentLines' };
  }
  for (const line of p.DocumentLines as unknown[]) {
    if (!line || typeof line !== 'object') {
      return { ok: false, reason: 'invalid_document_line' };
    }
    const l = line as Record<string, unknown>;
    if (typeof l.ItemCode !== 'string' || l.ItemCode.length === 0) {
      return { ok: false, reason: 'missing_ItemCode' };
    }
    if (typeof l.Quantity !== 'number' || l.Quantity <= 0) {
      return { ok: false, reason: 'invalid_Quantity' };
    }
    if (typeof l.WarehouseCode !== 'string' || l.WarehouseCode.length === 0) {
      return { ok: false, reason: 'missing_WarehouseCode' };
    }
  }
  return { ok: true };
}

/**
 * Convierte input modern (payload de outbox) al shape legacy de SAP SL.
 * Si el caller ya mandaba el shape legacy (CardCode/DocumentLines), lo deja.
 * Si mandaba el shape modern (lineas:[{sku, qty}]), lo transforma.
 */
export function buildLegacyPayload(input: SapAdapterInput): Record<string, unknown> {
  const p = (input.payload as Record<string, unknown>) ?? {};
  // Si ya trae CardCode + DocumentLines, asumir shape legacy.
  if (
    typeof p.CardCode === 'string' &&
    Array.isArray(p.DocumentLines) &&
    p.DocumentLines.length > 0
  ) {
    return { ...p, NumAtCard: input.idempotencyKey };
  }
  // Transformar shape modern -> legacy.
  const lineas = Array.isArray(p.lineas) ? (p.lineas as Array<Record<string, unknown>>) : [];
  const documentLines = lineas.map((l) => ({
    ItemCode: typeof l.sku === 'string' ? l.sku : String(l.sku ?? ''),
    Quantity: typeof l.qty === 'number' ? l.qty : Number(l.qty ?? 0),
    WarehouseCode: typeof l.warehouseCode === 'string' ? l.warehouseCode : '11',
    ...(typeof l.price === 'number' ? { Price: l.price } : {}),
    ...(typeof l.discountPercent === 'number'
      ? { DiscountPercent: l.discountPercent }
      : {}),
  }));
  return {
    CardCode: typeof p.cardCode === 'string' ? p.cardCode : (p.CardCode as string) ?? '',
    SalesPersonCode:
      typeof p.salesPersonCode === 'number' ? p.salesPersonCode : -1,
    DocumentLines: documentLines,
    U_AppOrderId: input.aggregateId,
    U_AppBatchId: typeof p.batchId === 'string' ? p.batchId : null,
    U_AppOrigen: typeof p.origen === 'string' ? p.origen : 'crm',
    NumAtCard: input.idempotencyKey,
  };
}

export function createRealSapAdapter(opts: RealAdapterOptions = {}): SapAdapterReal {
  const mode: SapAdapterMode = resolveMode(opts.mode);
  const enabled: boolean = resolveEnabled(opts.enabled);
  const defaultMockMode: SapSimulationMode = opts.defaultMockMode ?? 'success';
  const underlying = createMockSapAdapter(defaultMockMode);
  const baseUrl = opts.baseUrl ?? process.env.SAP_BASE_URL ?? '';
  const companyDb = opts.companyDb ?? process.env.SAP_COMPANY_DB ?? '';
  const userName = opts.userName ?? process.env.SAP_USER ?? '';
  const password = opts.password ?? process.env.SAP_PASSWORD ?? '';
  const quotationsPath = opts.quotationsPath ?? DEFAULT_QUOTATIONS_PATH;
  const loginPath = opts.loginPath ?? DEFAULT_LOGIN_PATH;
  const requestTimeoutMs =
    opts.requestTimeoutMs ?? Number(process.env.SAP_REQUEST_TIMEOUT_MS ?? 30_000);
  const fetchImpl = opts.fetchImpl ?? (globalThis.fetch as typeof fetch | undefined);
  let sentCount = 0;
  let killSwitchHits = 0;
  let loginCount = 0;
  let preCheckHits = 0;
  let preCheckMatches = 0;
  let sessionExpiredReloginCount = 0;
  // Session cookie caching: reusa B1SESSION hasta que SAP devuelva 401.
  let cachedCookie: string | null = null;

  async function sendToSAP(input: SapAdapterInput): Promise<SapAdapterResponse> {
    sentCount += 1;
    if (!input.idempotencyKey) {
      return { ok: false, error: 'idempotency_key_required' };
    }

    // Kill switch solo relevante en 'real' (unica rama que tocaria SAP).
    if (!enabled && mode === 'real') {
      killSwitchHits += 1;
      return {
        ok: false,
        ambiguous: true,
        error: 'sap_adapter_disabled_kill_switch',
        response: { killSwitch: true, mode },
      };
    }

    // Validacion de contrato solo para pedido_confirmed (SQ). En 'real-stub'
    // y 'real' validamos que el payload cumpla el shape legacy.
    if (input.aggregateType === 'pedido' && input.eventType === 'pedido_confirmed') {
      if (mode === 'real-stub' || mode === 'real') {
        const legacy = buildLegacyPayload(input);
        const check = validateQuotationShape(legacy);
        if (!check.ok) {
          return {
            ok: false,
            error: `contract_violation:${check.reason}`,
            response: { contract: 'legacy-quotations', check: check.reason },
          };
        }
        if (mode === 'real') return callRealQuotation(input, legacy);
      }
    }

    // mock / real-stub (non-pedido_confirmed o payload invalido) -> delega al mock.
    const resp = await underlying.sendToSAP(input);
    if (mode === 'real-stub' && resp.ok) {
      return {
        ...resp,
        response: {
          ...resp.response,
          __adapter: 'real-stub',
          __contractVersion: CONTRACT_VERSION,
          __endpoint: quotationsPath,
          __idempotencyChannel: 'NumAtCard',
          NumAtCard: input.idempotencyKey,
        },
      };
    }
    return resp;
  }

  /**
   * R22 — Real HTTP branch: login + pre-check (NumAtCard) + POST /Quotations.
   *
   * Flow:
   *   1. Asegurar session (login si cachedCookie es null).
   *   2. GET /Quotations?$filter=NumAtCard eq '<key>' -> si match, duplicate OK.
   *   3. POST /Quotations con payload legacy.
   *   4. Si 401 -> re-login, 1 reintento del POST.
   *   5. 2xx con DocNum -> ok.
   *   6. 4xx no-401 -> error (no-retriable, validacion).
   *   7. 5xx / network / timeout -> ambiguous (retriable).
   *
   * El escritor productivo tolera "retry seguro" por que la pre-check
   * NumAtCard reconcilia si SAP creo la SQ antes del timeout. Esto preserva
   * ese mismo comportamiento.
   */
  async function callRealQuotation(
    input: SapAdapterInput,
    legacyPayload: Record<string, unknown>,
  ): Promise<SapAdapterResponse> {
    if (!fetchImpl) {
      return { ok: false, ambiguous: true, error: 'fetch_not_available_in_runtime' };
    }
    if (!baseUrl) {
      return { ok: false, error: 'sap_base_url_not_configured' };
    }
    if (!companyDb || !userName || !password) {
      return { ok: false, error: 'sap_credentials_not_configured' };
    }

    // Login si no hay cookie cacheada.
    if (!cachedCookie) {
      const loginRes = await doLogin();
      if (!loginRes.ok) return loginRes.resp;
    }

    // Pre-check por NumAtCard: si SAP ya tiene la SQ, no re-POST.
    const precheck = await preCheckNumAtCard(input.idempotencyKey);
    if (precheck.kind === 'match') {
      return {
        ok: true,
        docNum: precheck.docNum,
        duplicate: true,
        response: {
          DocNum: precheck.docNum,
          DocEntry: precheck.docEntry,
          NumAtCard: input.idempotencyKey,
          __adapter: 'real',
          __contractVersion: CONTRACT_VERSION,
          __preCheckMatch: true,
        },
      };
    }
    if (precheck.kind === 'ambiguous') {
      return {
        ok: false,
        ambiguous: true,
        error: `precheck_${precheck.reason}`,
        response: { precheck: precheck.reason },
      };
    }

    // POST a /Quotations. Si 401 -> re-login + 1 reintento.
    let attempt = 0;
    let resp: SapAdapterResponse | null = null;
    while (attempt < 2) {
      attempt += 1;
      const r = await doQuotationPost(legacyPayload);
      if (r.kind === 'reauth' && attempt < 2) {
        sessionExpiredReloginCount += 1;
        cachedCookie = null;
        const loginRes = await doLogin();
        if (!loginRes.ok) return loginRes.resp;
        continue;
      }
      resp = r.resp;
      break;
    }
    return resp ?? { ok: false, ambiguous: true, error: 'post_exhausted' };
  }

  async function doLogin(): Promise<
    { ok: true } | { ok: false; resp: SapAdapterResponse }
  > {
    if (!fetchImpl) {
      return {
        ok: false,
        resp: { ok: false, ambiguous: true, error: 'fetch_not_available' },
      };
    }
    loginCount += 1;
    const url = `${baseUrl.replace(/\/+$/, '')}${loginPath}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      const r = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          CompanyDB: companyDb,
          UserName: userName,
          Password: password,
        }),
        signal: controller.signal,
      });
      if (!r.ok) {
        return {
          ok: false,
          resp: {
            ok: false,
            ambiguous: r.status >= 500,
            error: `sap_login_${r.status}`,
          },
        };
      }
      const cookie = extractB1Session(r.headers.get('set-cookie'));
      if (!cookie) {
        return {
          ok: false,
          resp: { ok: false, ambiguous: true, error: 'sap_login_no_cookie' },
        };
      }
      cachedCookie = cookie;
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isAbort = msg.includes('aborted') || msg.includes('AbortError');
      return {
        ok: false,
        resp: {
          ok: false,
          ambiguous: true,
          error: isAbort ? 'sap_login_timeout' : `sap_login_network:${msg.slice(0, 180)}`,
        },
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function preCheckNumAtCard(
    key: string,
  ): Promise<
    | { kind: 'none' }
    | { kind: 'match'; docNum: number; docEntry: number }
    | { kind: 'ambiguous'; reason: string }
  > {
    if (!fetchImpl) return { kind: 'ambiguous', reason: 'fetch_unavailable' };
    preCheckHits += 1;
    const filter = encodeURIComponent(`NumAtCard eq '${key}'`);
    const url = `${baseUrl.replace(/\/+$/, '')}${quotationsPath}?$filter=${filter}&$select=DocEntry,DocNum,NumAtCard&$top=1`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      const r = await fetchImpl(url, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          ...(cachedCookie ? { Cookie: cachedCookie } : {}),
        },
        signal: controller.signal,
      });
      if (r.status === 401) {
        // Session expired: caller hara re-login en el POST.
        return { kind: 'none' };
      }
      if (!r.ok) {
        // 5xx/4xx en pre-check: NO bloqueamos, dejamos que el POST siga su curso
        // (el pre-check es best-effort; si el POST crea SQ duplicada, el proximo
        // retry la detectara via NumAtCard UNIQUE constraint en SAP).
        return { kind: 'ambiguous', reason: `http_${r.status}` };
      }
      const body = (await r.json()) as { value?: Array<Record<string, unknown>> };
      const rows = Array.isArray(body.value) ? body.value : [];
      if (rows.length === 0) return { kind: 'none' };
      const first = rows[0]!;
      const docNum = Number(first.DocNum);
      const docEntry = Number(first.DocEntry);
      if (!Number.isFinite(docNum)) {
        return { kind: 'ambiguous', reason: 'bad_doc_num' };
      }
      preCheckMatches += 1;
      return { kind: 'match', docNum, docEntry: Number.isFinite(docEntry) ? docEntry : docNum };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isAbort = msg.includes('aborted') || msg.includes('AbortError');
      return { kind: 'ambiguous', reason: isAbort ? 'timeout' : `network:${msg.slice(0, 120)}` };
    } finally {
      clearTimeout(timer);
    }
  }

  async function doQuotationPost(
    legacyPayload: Record<string, unknown>,
  ): Promise<
    | { kind: 'done'; resp: SapAdapterResponse }
    | { kind: 'reauth'; resp: SapAdapterResponse }
  > {
    if (!fetchImpl) {
      return {
        kind: 'done',
        resp: { ok: false, ambiguous: true, error: 'fetch_unavailable' },
      };
    }
    const url = `${baseUrl.replace(/\/+$/, '')}${quotationsPath}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      const r = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(cachedCookie ? { Cookie: cachedCookie } : {}),
        },
        body: JSON.stringify(legacyPayload),
        signal: controller.signal,
      });
      const text = await r.text();
      let body: Record<string, unknown> = {};
      try {
        body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        body = { raw: text.slice(0, 1000) };
      }
      if (r.status === 401) {
        return {
          kind: 'reauth',
          resp: { ok: false, ambiguous: true, error: 'sap_401_session_expired' },
        };
      }
      if (r.status >= 200 && r.status < 300) {
        const docNum = typeof body.DocNum === 'number' ? body.DocNum : Number(body.DocNum);
        if (!Number.isFinite(docNum)) {
          return {
            kind: 'done',
            resp: {
              ok: false,
              ambiguous: true,
              error: 'sap_2xx_without_doc_num',
              response: body,
            },
          };
        }
        return {
          kind: 'done',
          resp: {
            ok: true,
            docNum,
            response: {
              ...body,
              __adapter: 'real',
              __contractVersion: CONTRACT_VERSION,
              __endpoint: quotationsPath,
              __idempotencyChannel: 'NumAtCard',
            },
          },
        };
      }
      if (r.status >= 400 && r.status < 500) {
        return {
          kind: 'done',
          resp: { ok: false, error: `sap_http_${r.status}`, response: body },
        };
      }
      return {
        kind: 'done',
        resp: {
          ok: false,
          ambiguous: true,
          error: `sap_http_${r.status}`,
          response: body,
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isAbort = msg.includes('aborted') || msg.includes('AbortError');
      return {
        kind: 'done',
        resp: {
          ok: false,
          ambiguous: true,
          error: isAbort ? 'sap_timeout' : `sap_network_error:${msg.slice(0, 180)}`,
        },
      };
    } finally {
      clearTimeout(timer);
    }
  }

  function forceNextMode(forced: SapSimulationMode): void {
    underlying.forceNextMode(forced);
  }

  function reset(): void {
    underlying.reset();
    sentCount = 0;
    killSwitchHits = 0;
    loginCount = 0;
    preCheckHits = 0;
    preCheckMatches = 0;
    sessionExpiredReloginCount = 0;
    cachedCookie = null;
  }

  function size(): number {
    return underlying.size();
  }

  function introspect(): SapAdapterRealIntrospect {
    const kind: SapAdapterRealIntrospect['kind'] =
      mode === 'mock' ? 'mock' : mode === 'real-stub' ? 'real-stub' : 'real';
    return {
      kind,
      mode,
      enabled,
      contractVersion: CONTRACT_VERSION,
      sentCount,
      killSwitchHits,
      loginCount,
      preCheckHits,
      preCheckMatches,
      sessionExpiredReloginCount,
    };
  }

  return {
    kind: 'mock',
    sendToSAP,
    forceNextMode,
    reset,
    size,
    introspect,
  };
}
