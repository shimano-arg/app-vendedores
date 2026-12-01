/**
 * R18 Frente C §9 — SAP Adapter (MOCK).
 *
 * ADVERTENCIA (CRITICA): este adapter NUNCA hace HTTP real contra SAP.
 * Es una simulacion in-memory determinista para que la outbox + worker +
 * reconciliation flow se prueben de punta a punta SIN tocar SAP productivo.
 *
 * El escritor SAP real vive en `functions/` (preservado R14 I7) y no se
 * modifica. En produccion este adapter sera reemplazado por un cliente
 * Service Layer HTTP; la interfaz `SapAdapter` queda estable.
 *
 * Variantes de simulacion (controladas por `mode` o por `payload.__simulate`):
 *   - 'success'   -> {ok:true, docNum: <deterministic>}
 *   - 'ambiguous' -> {ok:false, ambiguous:true}  (timeout / sin respuesta)
 *   - 'error'     -> {ok:false, error:'<string>'}
 *   - 'duplicate' -> {ok:true, docNum: <prev>, duplicate:true}
 *                    simula que SAP ya habia procesado la misma
 *                    idempotency_key (reintento post-ambiguous).
 *
 * Idempotency: el mock mantiene un cache por `idempotencyKey`. Si una
 * segunda llamada llega con la misma key, responde `duplicate` con el
 * mismo docNum. Esto reproduce el comportamiento esperado en SAP real
 * con DocumentReferences + U_IDempotencyKey.
 */

export interface SapAdapterInput {
  readonly aggregateType:
    | 'pedido'
    | 'nota_credito'
    | 'alta_cliente'
    | 'reparto';
  readonly aggregateId: string;
  readonly eventType: string;
  readonly idempotencyKey: string;
  readonly payload: unknown;
}

export interface SapAdapterOk {
  readonly ok: true;
  readonly docNum: number;
  readonly duplicate?: boolean;
  readonly response: Record<string, unknown>;
}

export interface SapAdapterAmbiguous {
  readonly ok: false;
  readonly ambiguous: true;
  readonly error?: string;
  readonly response?: Record<string, unknown>;
}

export interface SapAdapterError {
  readonly ok: false;
  readonly ambiguous?: false;
  readonly error: string;
  readonly response?: Record<string, unknown>;
}

export type SapAdapterResponse =
  | SapAdapterOk
  | SapAdapterAmbiguous
  | SapAdapterError;

export type SapSimulationMode = 'success' | 'ambiguous' | 'error' | 'duplicate';

export interface SapAdapter {
  readonly kind: 'mock';
  sendToSAP(input: SapAdapterInput): Promise<SapAdapterResponse>;
  /** Fuerza el proximo call a devolver el mode pedido. Para tests. */
  forceNextMode(mode: SapSimulationMode): void;
  /** Reset cache de idempotencia. */
  reset(): void;
  /** Introspeccion para tests: cuantos docNum llevamos emitidos. */
  size(): number;
}

interface CachedResponse {
  readonly docNum: number;
  readonly response: Record<string, unknown>;
}

/**
 * Deriva un docNum determinista desde la idempotencyKey.
 * Rango 900000-999999 para no colisionar con order_number (>= 100000)
 * o con doc_num SAP reales (< 900000 historicamente).
 */
function derivedDocNum(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i += 1) {
    h = (h * 31 + key.charCodeAt(i)) >>> 0;
  }
  return 900000 + (h % 100000);
}

export function createMockSapAdapter(
  defaultMode: SapSimulationMode = 'success',
): SapAdapter {
  const cache = new Map<string, CachedResponse>();
  let forcedMode: SapSimulationMode | null = null;

  return {
    kind: 'mock',

    async sendToSAP(input: SapAdapterInput): Promise<SapAdapterResponse> {
      if (
        typeof input.idempotencyKey !== 'string' ||
        input.idempotencyKey.length === 0
      ) {
        return {
          ok: false,
          error: 'idempotency_key_required',
        };
      }
      // Cache hit -> siempre `duplicate` OK con el mismo docNum.
      const cached = cache.get(input.idempotencyKey);
      if (cached) {
        return {
          ok: true,
          docNum: cached.docNum,
          duplicate: true,
          response: { ...cached.response, duplicate: true },
        };
      }

      const payload = (input.payload as { __simulate?: SapSimulationMode }) ?? {};
      const mode =
        forcedMode ??
        (payload.__simulate as SapSimulationMode | undefined) ??
        defaultMode;
      // Consume forced mode (single-shot).
      forcedMode = null;

      if (mode === 'ambiguous') {
        // No se cachea: el adapter no SABE si SAP guardo o no.
        return {
          ok: false,
          ambiguous: true,
          error: 'sap_timeout_or_no_response',
        };
      }
      if (mode === 'error') {
        return {
          ok: false,
          error: 'sap_error_simulated',
          response: { reason: 'validation_failed' },
        };
      }

      const docNum = derivedDocNum(input.idempotencyKey);
      const response: Record<string, unknown> = {
        docNum,
        aggregateType: input.aggregateType,
        eventType: input.eventType,
      };
      cache.set(input.idempotencyKey, { docNum, response });
      return {
        ok: true,
        docNum,
        response,
      };
    },

    forceNextMode(mode: SapSimulationMode): void {
      forcedMode = mode;
    },

    reset(): void {
      cache.clear();
      forcedMode = null;
    },

    size(): number {
      return cache.size;
    },
  };
}

/**
 * Singleton para uso en rutas en modo dev/test. En prod se inyecta por DI.
 */
let singletonAdapter: SapAdapter | null = null;

export function getSapAdapter(): SapAdapter {
  if (!singletonAdapter) {
    singletonAdapter = createMockSapAdapter('success');
  }
  return singletonAdapter;
}

export function setSapAdapter(adapter: SapAdapter): void {
  singletonAdapter = adapter;
}

export function resetSapAdapter(): void {
  singletonAdapter = null;
}
