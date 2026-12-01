import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import StockAsignadoPage from '../app/stock-asignado/page';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (_k: string) => undefined }),
}));

const okResponse = (body: unknown): Response =>
  ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const failResponse = (status: number, body: unknown): Response =>
  ({ ok: false, status, json: async () => body }) as unknown as Response;

const FIXTURE_PEDIDOS = [
  {
    id: 'pedido-x1',
    vendedorId: 'v1',
    clienteId: 'c1',
    state: 'pending',
    createdAt: '2026-12-01T09:00:00.000Z',
    lineas: [],
  },
];
const FIXTURE_ASIG = [
  {
    id: 'asig-1',
    pedidoId: 'pedido-x1',
    pedidoLineaId: 'line-1',
    sku: 'SKU-001',
    deposito: '11',
    qtyAsignada: 3,
    qtyEntregada: 0,
    assignedBy: 'user-admin',
    assignedAt: '2026-12-01T10:00:00.000Z',
    releasedAt: null,
  },
];

describe('StockAsignadoPage', () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('error panel cuando el fetch de pedidos falla', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => failResponse(401, { error: 'unauthorized' })),
    );
    const ui = await StockAsignadoPage({ searchParams: Promise.resolve({}) });
    render(ui);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('sin pedidoId, muestra formulario de alta y mensaje de busqueda', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => okResponse({ data: FIXTURE_PEDIDOS, total: 1 })),
    );
    const ui = await StockAsignadoPage({ searchParams: Promise.resolve({}) });
    render(ui);
    expect(screen.getByText('Stock Asignado (ASIG)')).toBeInTheDocument();
    expect(screen.getByText(/Asignar manualmente/i)).toBeInTheDocument();
    expect(screen.getByText(/Ingresa un pedido/i)).toBeInTheDocument();
  });

  it('con pedidoId, lista las ASIG del pedido', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/tx/asig/pedido/pedido-x1')) {
        return okResponse({ data: FIXTURE_ASIG, total: 1 });
      }
      return okResponse({ data: FIXTURE_PEDIDOS, total: 1 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const ui = await StockAsignadoPage({
      searchParams: Promise.resolve({ pedidoId: 'pedido-x1' }),
    });
    render(ui);
    expect(screen.getByText('SKU-001')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Liberar/i })).toBeInTheDocument();
  });

  it('muestra "released" si la ASIG esta liberada', async () => {
    const released = [{ ...FIXTURE_ASIG[0]!, releasedAt: '2026-12-01T12:00:00.000Z' }];
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/tx/asig/pedido/pedido-x1')) {
        return okResponse({ data: released, total: 1 });
      }
      return okResponse({ data: FIXTURE_PEDIDOS, total: 1 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const ui = await StockAsignadoPage({
      searchParams: Promise.resolve({ pedidoId: 'pedido-x1' }),
    });
    render(ui);
    expect(screen.getAllByText(/released/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole('button', { name: /Liberar/i })).toBeNull();
  });
});
