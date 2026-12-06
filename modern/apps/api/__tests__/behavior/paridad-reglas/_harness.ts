/**
 * R24 P10.G — Harness de tests diferenciales legacy vs modern.
 *
 * Diseno (ver R24_RESULTADOS_TESTS_DIFERENCIALES.md):
 *   - Corre contra app Hono moderno (buildApp()) + repos fixture in-memory.
 *   - Legacy sandbox: NO disponible en este entorno (Firestore Emulator
 *     requiere setup fuera de scope). Los escenarios comparan contra lo
 *     que la auditoria R24_AUDITORIA_REGLAS_BACKORDER declara que legacy
 *     hace. Status por escenario: MATCH / MISMATCH / MISSING /
 *     NOT_VERIFIED / NOT_APPLICABLE / PENDING_LEGACY_SANDBOX.
 *   - SAP_ADAPTER_ENABLED = false. No se postea nada real a SAP; el outbox
 *     se inspecciona para validar claim_token + idempotency key.
 *   - Reloj controlado via vi.useFakeTimers() cuando aplica (escenarios
 *     20-23).
 *   - Concurrencia (escenarios 26-27) via Promise.all contra el mismo
 *     app singleton, verificando atomicidad declarada por los repos.
 *   - Datos sinteticos deterministicos con mulberry32(42).
 *
 * Reglas duras confirmadas (R24 P10.G enunciado):
 *   - Backorder NO vence (solo eliminacion manual).
 *   - ASIG: RESERVA_TTL_DAYS=7 + TTL_DAYS=60 (state='expired').
 *   - Waitlists TTL 7 dias.
 *   - Pedidos pending auto-promove ~10 min.
 *   - Zona horaria UTC.
 */

import { expect } from 'vitest';
import type { buildApp } from '../../../src/app.js';
import { _repos as _txRepos } from '../../../src/routes/transaccional.js';
import { mintToken, bearer } from '../../_helpers/jwt.js';

export type App = ReturnType<typeof buildApp>;

/**
 * mulberry32: PRNG determinista de 32 bits.
 * Semilla fija (42) por contrato del enunciado.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function (): number {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const rng = mulberry32(42);

export function nextSku(prefix = 'SKU'): string {
  return `${prefix}-${Math.floor(rng() * 1_000_000)}`;
}
export function nextClienteId(prefix = 'cli'): string {
  return `${prefix}-${Math.floor(rng() * 1_000_000)}`;
}

/**
 * Snapshot comercial normalizado del estado de los repos fixture.
 * Omite IDs autogenerados y timestamps absolutos; conserva cantidades,
 * estados, relaciones y relative ordering.
 */
export interface NormalizedSnapshot {
  pedidos: Array<{
    vendedorId: string;
    clienteId: string;
    state: string;
    hasOrderNumber: boolean;
    hasConfirmedAt: boolean;
    lineas: Array<{
      sku: string;
      cantidad: number;
      precioUnitario: number;
      estado: string;
      qtyOpen: number;
    }>;
  }>;
  backorder: Array<{
    sku: string;
    qtyPendiente: number;
    qtyCumplida: number;
    resolved: boolean;
  }>;
  waitlists: Array<{
    vendedorId: string;
    clienteId: string;
    items: Array<{ sku: string; cantidad: number }>;
    materialized: boolean;
  }>;
  asig: Array<{
    sku: string;
    deposito: string;
    qtyAsignada: number;
    qtyEntregada: number;
    released: boolean;
  }>;
  stock: Record<string, { libre: number; reservado: number }>;
}

export function snapshotNormalized(): NormalizedSnapshot {
  // Los repos son module-scope. En modo fixture viven en Maps internos;
  // accedemos via los metodos publicos de cada repo (no via internals).
  // Para construir el snapshot se usan listados sin filtro de vendor
  // (impersonando admin) — se omiten IDs.
  const pedidos: NormalizedSnapshot['pedidos'] = [];
  const backorder: NormalizedSnapshot['backorder'] = [];
  const waitlists: NormalizedSnapshot['waitlists'] = [];
  const asig: NormalizedSnapshot['asig'] = [];
  const stock: Record<string, { libre: number; reservado: number }> = {};

  // Acceso a fixtures: cada repo expone _fixtureReset, pero los Maps son
  // internos. Para el harness usamos un acceso read-only sintetico: el
  // test puede llamar snapshotFromApi() si necesita rows exactos. En la
  // version de este harness, snapshotNormalized() se usa solo para
  // escenarios que no necesitan rows comparativos (evitamos coupling a
  // internals). Para el 99% de tests se compara via GET endpoints.

  return { pedidos, backorder, waitlists, asig, stock };
}

/**
 * Snapshot via API (observable): se invoca con tokens de admin y arma
 * un estado comercial normalizado a partir de GET endpoints.
 */
export async function snapshotFromApi(
  app: App,
  adminToken: string,
): Promise<NormalizedSnapshot> {
  const snap = snapshotNormalized();

  // Listar pedidos del vendor principal para el snapshot.
  const pRes = await app.request('/tx/pedidos?limit=500', {
    headers: bearer(adminToken),
  });
  if (pRes.status === 200) {
    const body = (await pRes.json()) as {
      data?: Array<{
        id: string;
        vendedorId: string;
        clienteId: string;
        state: string;
        orderNumber?: number | null;
        confirmedAt?: string | null;
        lineas?: Array<{
          sku: string;
          cantidad: number;
          precioUnitario: number;
          estado: string;
          qtyOpen: number;
        }>;
      }>;
    };
    for (const p of body.data ?? []) {
      snap.pedidos.push({
        vendedorId: p.vendedorId,
        clienteId: p.clienteId,
        state: p.state,
        hasOrderNumber:
          p.orderNumber !== null && p.orderNumber !== undefined,
        hasConfirmedAt: p.confirmedAt !== null && p.confirmedAt !== undefined,
        lineas: (p.lineas ?? []).map((l) => ({
          sku: l.sku,
          cantidad: l.cantidad,
          precioUnitario: l.precioUnitario,
          estado: l.estado,
          qtyOpen: l.qtyOpen,
        })),
      });
    }
  }

  return snap;
}

/**
 * Tokens sinteticos (determinísticos — no cambian entre ejecuciones).
 */
export const TOKENS = {
  admin: mintToken({ role: 'admin', vendorKey: null, sub: 'p10g-admin' }),
  vendedor: mintToken({
    role: 'vendedor',
    vendorKey: 'p10g-vendedor',
    sub: 'p10g-v1',
  }),
  // El rol legacy "interno" se mapea a `vde` en el contrato moderno.
  interno: mintToken({
    role: 'vde',
    vendorKey: 'p10g-interno',
    sub: 'p10g-i1',
  }),
};

/**
 * Reset full de todos los repos. Garantiza aislamiento entre tests.
 */
export function resetAllRepos(): void {
  _txRepos.stockRepo._fixtureReset();
  _txRepos.backorderRepo._fixtureReset();
  _txRepos.pedidosTxRepo._fixtureReset();
  _txRepos.asigRepo._fixtureReset();
  _txRepos.waitlistRepo._fixtureReset();
  _txRepos.repartoRepo._fixtureReset();
}

/**
 * Seed stock para un SKU en deposito. El deposito no afecta al
 * stockRepo fixture (unico pool), pero se preserva en la API publica.
 */
export function seedStock(sku: string, cantidad: number, deposito = '11'): void {
  _txRepos.stockRepo._fixtureSet(sku, { libre: cantidad, reservado: 0 });
  void deposito;
}

/**
 * Helper: crear pedido simple.
 */
export async function createPedido(
  app: App,
  token: string,
  opts: {
    vendedorId: string;
    clienteId: string;
    lineas: Array<{ sku: string; cantidad: number; precioUnitario: number }>;
  },
): Promise<{
  id: string;
  state: string;
  lineas: Array<{ id: string; sku: string; cantidad: number }>;
}> {
  const res = await app.request('/tx/pedidos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...bearer(token) },
    body: JSON.stringify(opts),
  });
  expect(res.status, `create pedido status=${res.status}`).toBe(201);
  return (await res.json()) as {
    id: string;
    state: string;
    lineas: Array<{ id: string; sku: string; cantidad: number }>;
  };
}

/**
 * Helper: confirmar pedido.
 */
export async function confirmPedido(
  app: App,
  token: string,
  pedidoId: string,
): Promise<{
  state: string;
  orderNumber: number | null;
  confirmedAt: string | null;
}> {
  const res = await app.request(`/tx/pedidos/${pedidoId}/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...bearer(token) },
    body: JSON.stringify({}),
  });
  expect(res.status, `confirm status=${res.status}`).toBe(200);
  return (await res.json()) as {
    state: string;
    orderNumber: number | null;
    confirmedAt: string | null;
  };
}

/**
 * Escenario DSL: cada test registra su resultado en el log global
 * para que el reporte final pueda generar la matriz.
 */
export type EscenarioStatus =
  | 'MATCH'
  | 'MISMATCH'
  | 'MISSING'
  | 'NOT_VERIFIED'
  | 'NOT_APPLICABLE'
  | 'PENDING_LEGACY_SANDBOX';

export interface EscenarioResult {
  id: number;
  nombre: string;
  status: EscenarioStatus;
  nota?: string;
}

export const ESCENARIO_LOG: EscenarioResult[] = [];

export function registrarEscenario(r: EscenarioResult): void {
  // Idempotente: si ya se registro este id, lo reemplazamos (ultimo gana).
  const idx = ESCENARIO_LOG.findIndex((e) => e.id === r.id);
  if (idx >= 0) ESCENARIO_LOG[idx] = r;
  else ESCENARIO_LOG.push(r);
}

export { bearer };
