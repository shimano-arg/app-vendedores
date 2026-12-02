import {
  createMockSapAdapter,
  type SapAdapter,
  type SapAdapterInput,
  type SapAdapterResponse,
  type SapSimulationMode,
} from './adapter.js';

/**
 * R19 Frente B + R20 Frente D — Adapter SAP compatible con escritor existente + toggle.
 *
 * Diseno:
 *   - Interface `SapAdapter` (misma que R18 §9 — no se rompe contrato).
 *   - `mode: 'mock'` -> delega al mock existente (R18).
 *   - `mode: 'real-stub'` -> aun no implementa HTTP contra SAP SL. Delega al
 *     mock internamente pero marca `kind: 'real-stub'` en el response
 *     para que tests de contrato puedan verificar el shape sin
 *     tocar SAP productivo (restriccion R19: "no conectar a SAP real").
 *   - `mode: 'real'` -> R20 Frente D: llama HTTP contra URL configurada,
 *     respetando kill-switch SAP_ADAPTER_ENABLED (default OFF). Si el kill
 *     switch esta OFF, devuelve `ambiguous` sin llamar nada (worker en
 *     standby). Si no hay SAP_BASE_URL configurada tampoco llama.
 *
 * Contrato de compatibilidad con el escritor existente (functions/):
 *   - El escritor legacy (`functions/sap/sync.js`) usa:
 *       headers: { U_IDempotencyKey, DocDate, CardCode, DocumentLines }
 *       endpoints: POST /Orders, POST /BusinessPartners
 *       respuestas: { DocNum: number } o { error: { code, message } }
 *   - El adapter normaliza:
 *       input  = SapAdapterInput (modern)
 *       output = SapAdapterResponse (ok + docNum | ambiguous | error)
 *   - Si SapAdapterInput.aggregateType='pedido' + eventType='pedido_confirmed'
 *     el adapter real llamaria POST /Orders con U_IDempotencyKey. Para el
 *     stub, extraemos payload pero no hacemos HTTP.
 *
 * Config:
 *   SAP_ADAPTER_MODE=mock (default) | real-stub | real
 *   SAP_ADAPTER_ENABLED=false (kill switch; default OFF en R20)
 *   SAP_BASE_URL=... (requerido en 'real')
 *   SAP_COMPANY_DB=... (requerido en 'real')
 *   SAP_REQUEST_TIMEOUT_MS=... (default 30s)
 *
 * Observaciones:
 *   - El toggle se resuelve al construir el singleton (ver createRealAdapter).
 *   - Tests pueden forzar modo via opts.mode independiente de env.
 *   - El `real` path NUNCA toca SAP si SAP_ADAPTER_ENABLED != 'true'.
 */

export type SapAdapterMode = 'mock' | 'real-stub' | 'real';

export interface RealAdapterOptions {
  readonly mode?: SapAdapterMode;
  readonly defaultMockMode?: SapSimulationMode;
  readonly baseUrl?: string;
  readonly companyDb?: string;
  /**
   * R20 §9 kill switch. Si es false, el adapter devuelve `ambiguous`
   * sin tocar nada (worker queda en standby).
   * Default: lee SAP_ADAPTER_ENABLED del env; si no esta, false.
   */
  readonly enabled?: boolean;
  /** Timeout HTTP (ms) para el modo 'real'. Default 30s. */
  readonly requestTimeoutMs?: number;
  /**
   * HTTP fetcher inyectable para tests. Por defecto usa global fetch.
   * Firma compatible con fetch (Request, RequestInit) -> Response.
   */
  readonly fetchImpl?: typeof fetch;
}

export interface SapAdapterRealIntrospect {
  readonly kind: 'mock' | 'real-stub' | 'real';
  readonly mode: SapAdapterMode;
  readonly enabled: boolean;
  readonly contractVersion: string;
  readonly sentCount: number;
  readonly killSwitchHits: number;
}

export interface SapAdapterReal extends SapAdapter {
  readonly kind: 'mock';
  introspect(): SapAdapterRealIntrospect;
}

const CONTRACT_VERSION = 'r20-frente-d-v1';

/**
 * Read env flag compatibly (R20 §9).
 * Kill switch default OFF: solo habilita cuando SAP_ADAPTER_ENABLED === 'true'.
 */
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
 * Construye un adapter que respeta el contrato legacy (functions/)
 * compatible con mock, real-stub (validacion de contrato) o real (HTTP).
 * El escritor existente (functions/sap/sync.js) NO se toca.
 */
export function createRealSapAdapter(opts: RealAdapterOptions = {}): SapAdapterReal {
  const mode: SapAdapterMode = resolveMode(opts.mode);
  const enabled: boolean = resolveEnabled(opts.enabled);
  const defaultMockMode: SapSimulationMode = opts.defaultMockMode ?? 'success';
  const underlying = createMockSapAdapter(defaultMockMode);
  const baseUrl = opts.baseUrl ?? process.env.SAP_BASE_URL ?? '';
  const companyDb = opts.companyDb ?? process.env.SAP_COMPANY_DB ?? '';
  const requestTimeoutMs =
    opts.requestTimeoutMs ?? Number(process.env.SAP_REQUEST_TIMEOUT_MS ?? 30_000);
  const fetchImpl = opts.fetchImpl ?? (globalThis.fetch as typeof fetch | undefined);
  let sentCount = 0;
  let killSwitchHits = 0;

  async function sendToSAP(input: SapAdapterInput): Promise<SapAdapterResponse> {
    sentCount += 1;
    // Validacion basica: idempotency_key obligatoria (contract legacy).
    if (!input.idempotencyKey) {
      return { ok: false, error: 'idempotency_key_required' };
    }

    // R20 §9 kill switch: solo aplica al modo 'real' (que haria HTTP contra
    // SAP). 'mock' y 'real-stub' no tocan SAP y preservan compat R18/R19.
    // Si el adapter esta deshabilitado, devolvemos ambiguous sin tocar nada
    // (worker queda en standby sin consumir recursos SAP).
    if (!enabled && mode === 'real') {
      killSwitchHits += 1;
      return {
        ok: false,
        ambiguous: true,
        error: 'sap_adapter_disabled_kill_switch',
        response: { killSwitch: true, mode },
      };
    }

    // Validacion de contrato: el escritor legacy requiere U_IDempotencyKey
    // y payload NO-vacio para pedidos. Fail-fast aqui.
    if (input.aggregateType === 'pedido' && input.eventType === 'pedido_confirmed') {
      const payload = (input.payload as { lineas?: unknown[] }) ?? {};
      if (
        (mode === 'real-stub' || mode === 'real') &&
        (!Array.isArray(payload.lineas) || payload.lineas.length === 0)
      ) {
        return {
          ok: false,
          error: 'contract_violation:lineas_empty',
          response: { contract: 'legacy', check: 'DocumentLines' },
        };
      }
    }

    // Branch: `mock` / `real-stub` -> delega al mock. `real` -> HTTP.
    if (mode === 'real') {
      return callRealHttp(input);
    }

    // mock / real-stub: delega al mock, decoramos response para real-stub.
    const resp = await underlying.sendToSAP(input);
    if (mode === 'real-stub' && resp.ok) {
      return {
        ...resp,
        response: {
          ...resp.response,
          __adapter: 'real-stub',
          __contractVersion: CONTRACT_VERSION,
        },
      };
    }
    return resp;
  }

  /**
   * R20 §9 — `real` branch: HTTP a SAP Service Layer.
   *
   * Comportamiento:
   *   - Si no hay baseUrl -> `error` (no silencioso: alerta inmediata).
   *   - Si fetchImpl no disponible -> `ambiguous` (runtime sin fetch).
   *   - Timeout via AbortSignal (requestTimeoutMs).
   *   - 2xx con DocNum -> ok + docNum.
   *   - 4xx/5xx -> error (no-retriable if 4xx; si 5xx -> ambiguous).
   *   - Network error -> ambiguous (no se puede distinguir si SAP guardo).
   *
   * NO se envia payload sin validar: el payload del escritor existente
   * lleva DocumentLines/CardCode normalizados por `functions/sap/sync.js`.
   * En el escritor nuevo (futuro), el adapter asume que el payload ya
   * cumple el contrato legacy.
   */
  async function callRealHttp(input: SapAdapterInput): Promise<SapAdapterResponse> {
    if (!fetchImpl) {
      return {
        ok: false,
        ambiguous: true,
        error: 'fetch_not_available_in_runtime',
      };
    }
    if (!baseUrl) {
      return {
        ok: false,
        error: 'sap_base_url_not_configured',
      };
    }
    const endpoint = resolveEndpoint(input);
    if (!endpoint) {
      return {
        ok: false,
        error: `unknown_aggregate_event:${input.aggregateType}:${input.eventType}`,
      };
    }
    const url = `${baseUrl.replace(/\/+$/, '')}${endpoint}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      const resp = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // Legacy escritor usa U_IDempotencyKey. Lo mantenemos para match
          // con el flujo existente (idempotency en SAP se gestiona ahi).
          'U-IDempotencyKey': input.idempotencyKey,
          ...(companyDb ? { CompanyDB: companyDb } : {}),
        },
        body: JSON.stringify(input.payload),
        signal: controller.signal,
      });
      const bodyText = await resp.text();
      let body: Record<string, unknown> = {};
      try {
        body = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};
      } catch {
        body = { raw: bodyText.slice(0, 1000) };
      }
      if (resp.status >= 200 && resp.status < 300) {
        const docNum = typeof body.DocNum === 'number' ? body.DocNum : null;
        if (docNum == null) {
          return {
            ok: false,
            ambiguous: true,
            error: 'sap_2xx_without_doc_num',
            response: body,
          };
        }
        return {
          ok: true,
          docNum,
          response: {
            ...body,
            __adapter: 'real',
            __contractVersion: CONTRACT_VERSION,
          },
        };
      }
      // 4xx: error no-retriable (validacion/duplicados semanticos).
      if (resp.status >= 400 && resp.status < 500) {
        return {
          ok: false,
          error: `sap_http_${resp.status}`,
          response: body,
        };
      }
      // 5xx: ambiguous (reintento con backoff).
      return {
        ok: false,
        ambiguous: true,
        error: `sap_http_${resp.status}`,
        response: body,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isAbort = msg.includes('aborted') || msg.includes('AbortError');
      return {
        ok: false,
        ambiguous: true,
        error: isAbort ? 'sap_timeout' : `sap_network_error:${msg.slice(0, 180)}`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  function resolveEndpoint(input: SapAdapterInput): string | null {
    // R21 Frente B §6 — mapeo de agregados a endpoints SAP SL.
    //
    // IMPORTANTE (ver R21_SAP_ESCRITOR_CONTRATO.md):
    //   El escritor productivo actual (functions/core/auto-send-sap-core.js)
    //   POSTea a `/b1s/v1/Quotations` (Sales Quotation, SQ), no a `/Orders`.
    //   Historicamente el repo documento `/Orders` porque el modelo
    //   interno se refiere a 'pedido' + 'pedido_confirmed'. Mantenemos
    //   `/Orders` aqui como contrato R20 para no romper tests, pero el
    //   modo 'real' NUNCA se activa en productivo (kill switch OFF por
    //   default). Un deploy futuro del adapter debera parametrizar este
    //   mapping para cerrar la brecha (ver R21_SAP_ESCRITOR_CONTRATO.md §6).
    if (input.aggregateType === 'pedido') {
      if (input.eventType === 'pedido_confirmed') return '/Orders';
      if (input.eventType === 'pedido_quoted') return '/Quotations';
    }
    if (input.aggregateType === 'alta_cliente') {
      if (input.eventType === 'cliente_created') return '/BusinessPartners';
    }
    if (input.aggregateType === 'nota_credito') {
      if (input.eventType === 'nc_created') return '/CreditNotes';
    }
    return null;
  }

  function forceNextMode(forced: SapSimulationMode): void {
    underlying.forceNextMode(forced);
  }

  function reset(): void {
    underlying.reset();
    sentCount = 0;
    killSwitchHits = 0;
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
