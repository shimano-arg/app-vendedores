import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// next/cache y next/headers no estan disponibles en entorno vitest puro;
// los mockeamos antes de importar actions.
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (_k: string) => undefined }),
}));

import {
  createPedidoAction,
  confirmPedidoAction,
  cancelPedidoAction,
} from '../app/pedidos/actions';

const okResponse = (body: unknown): Response =>
  ({ ok: true, status: 201, json: async () => body }) as unknown as Response;
const failResponse = (status: number, body: unknown): Response =>
  ({ ok: false, status, json: async () => body }) as unknown as Response;

function formOf(data: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(data)) fd.append(k, v);
  return fd;
}

describe('createPedidoAction', () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('devuelve error de validacion con payload invalido', async () => {
    const fd = formOf({
      vendedorId: '',
      clienteId: '',
      lineas_json: '[]',
    });
    const r = await createPedidoAction(null, fd);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('zod_error');
      expect(r.fieldErrors).toBeDefined();
    }
  });

  it('devuelve parse_error si el JSON de lineas no parsea', async () => {
    const fd = formOf({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas_json: '{this is not json',
    });
    const r = await createPedidoAction(null, fd);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('parse_error');
  });

  it('propaga error del API cuando el POST falla', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => failResponse(401, { error: 'unauthorized', code: 'missing_token' })),
    );
    const fd = formOf({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas_json: JSON.stringify([
        { sku: 'SKU-001', cantidad: 1, precioUnitario: 100 },
      ]),
    });
    const r = await createPedidoAction(null, fd);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('missing_token');
  });

  it('devuelve ok con el pedido creado', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        okResponse({
          id: 'pedido-new-1',
          vendedorId: 'v1',
          clienteId: 'c1',
          lineas: [{ sku: 'SKU-001', cantidad: 1, precioUnitario: 100 }],
          state: 'pending',
          createdAt: '2026-12-01T00:00:00.000Z',
        }),
      ),
    );
    const fd = formOf({
      vendedorId: 'v1',
      clienteId: 'c1',
      lineas_json: JSON.stringify([
        { sku: 'SKU-001', cantidad: 1, precioUnitario: 100 },
      ]),
    });
    const r = await createPedidoAction(null, fd);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.id).toBe('pedido-new-1');
  });
});

describe('confirmPedidoAction', () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('rechaza id invalido sin llegar al API', async () => {
    const r = await confirmPedidoAction('');
    expect(r.ok).toBe(false);
  });

  it('confirma y devuelve pedido', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        okResponse({
          id: 'pedido-x1',
          vendedorId: 'v1',
          clienteId: 'c1',
          lineas: [],
          state: 'confirmed',
          createdAt: '2026-12-01T00:00:00.000Z',
        }),
      ),
    );
    const r = await confirmPedidoAction('pedido-x1');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.state).toBe('confirmed');
  });

  it('propaga 409 conflict', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => failResponse(409, { error: 'conflict', code: 'invalid_state' })),
    );
    const r = await confirmPedidoAction('pedido-x1');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('invalid_state');
  });
});

describe('cancelPedidoAction (DELETE)', () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('rechaza id invalido', async () => {
    const r = await cancelPedidoAction('');
    expect(r.ok).toBe(false);
  });

  it('cancela y devuelve pedido con state=cancelled', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        okResponse({
          id: 'pedido-x1',
          vendedorId: 'v1',
          clienteId: 'c1',
          lineas: [],
          state: 'cancelled',
          createdAt: '2026-12-01T00:00:00.000Z',
        }),
      ),
    );
    const r = await cancelPedidoAction('pedido-x1');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.state).toBe('cancelled');
  });
});
