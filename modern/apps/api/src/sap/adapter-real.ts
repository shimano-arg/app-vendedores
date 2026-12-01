import {
  createMockSapAdapter,
  type SapAdapter,
  type SapAdapterInput,
  type SapAdapterResponse,
  type SapSimulationMode,
} from './adapter.js';

/**
 * R19 Frente B — Adapter SAP compatible con escritor existente + toggle.
 *
 * Diseño:
 *   - Interface `SapAdapter` (misma que R18 §9 — no se rompe contrato).
 *   - `mode: 'mock'` → delega al mock existente (R18).
 *   - `mode: 'real'` → aun no implementa HTTP contra SAP SL. Delega al
 *     mock internamente pero marca `kind: 'real-stub'` en el response
 *     para que tests de contrato puedan verificar el shape sin
 *     tocar SAP productivo (restriccion R19: "no conectar a SAP real").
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
 *   SAP_ADAPTER_MODE=mock (default) | real-stub
 *   SAP_BASE_URL=... (solo requerido para 'real' futuro)
 *   SAP_COMPANY_DB=... (solo requerido para 'real' futuro)
 *
 * Observaciones:
 *   - El toggle se resuelve al construir el singleton (ver createRealAdapter).
 *   - Tests pueden forzar modo via opts.mode independiente de env.
 */

export type SapAdapterMode = 'mock' | 'real-stub';

export interface RealAdapterOptions {
  readonly mode?: SapAdapterMode;
  readonly defaultMockMode?: SapSimulationMode;
  readonly baseUrl?: string;
  readonly companyDb?: string;
}

export interface SapAdapterRealIntrospect {
  readonly kind: 'mock' | 'real-stub';
  readonly mode: SapAdapterMode;
  readonly contractVersion: string;
  readonly sentCount: number;
}

export interface SapAdapterReal extends SapAdapter {
  readonly kind: 'mock';
  introspect(): SapAdapterRealIntrospect;
}

const CONTRACT_VERSION = 'r19-frente-b-v1';

/**
 * Construye un adapter que respeta el contrato legacy (functions/)
 * pero NO toca SAP real. Internamente delega al mock de R18.
 */
export function createRealSapAdapter(opts: RealAdapterOptions = {}): SapAdapterReal {
  const mode: SapAdapterMode = opts.mode ?? (process.env.SAP_ADAPTER_MODE === 'real-stub' ? 'real-stub' : 'mock');
  const defaultMockMode: SapSimulationMode = opts.defaultMockMode ?? 'success';
  const underlying = createMockSapAdapter(defaultMockMode);
  let sentCount = 0;

  async function sendToSAP(input: SapAdapterInput): Promise<SapAdapterResponse> {
    sentCount += 1;
    // Validacion de contrato: el escritor legacy requiere U_IDempotencyKey
    // y payload NO-vacio para pedidos. Fail-fast aqui.
    if (!input.idempotencyKey) {
      return { ok: false, error: 'idempotency_key_required' };
    }
    if (input.aggregateType === 'pedido' && input.eventType === 'pedido_confirmed') {
      // El legacy require DocumentLines no-empty. En modo stub lo validamos
      // sobre el payload.
      const payload = (input.payload as { lineas?: unknown[] }) ?? {};
      if (mode === 'real-stub' && (!Array.isArray(payload.lineas) || payload.lineas.length === 0)) {
        return {
          ok: false,
          error: 'contract_violation:lineas_empty',
          response: { contract: 'legacy', check: 'DocumentLines' },
        };
      }
    }
    // En ambos modos (mock y real-stub) delegamos al mock. La diferencia
    // es la validacion de contrato y los campos de response.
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

  function forceNextMode(mode: SapSimulationMode): void {
    underlying.forceNextMode(mode);
  }

  function reset(): void {
    underlying.reset();
    sentCount = 0;
  }

  function size(): number {
    return underlying.size();
  }

  function introspect(): SapAdapterRealIntrospect {
    return {
      kind: mode === 'mock' ? 'mock' : 'real-stub',
      mode,
      contractVersion: CONTRACT_VERSION,
      sentCount,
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
