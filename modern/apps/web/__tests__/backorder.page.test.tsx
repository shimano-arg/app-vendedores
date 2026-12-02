import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import BackorderPage from '../app/backorder/page';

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

const now = new Date('2026-12-01T12:00:00.000Z').getTime();

describe('BackorderPage', () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('sin filtros, pide elegir pedido o SKU', async () => {
    const ui = await BackorderPage({ searchParams: Promise.resolve({}) });
    render(ui);
    // R24 P5.C: heading identificado por testid.
    expect(screen.getByTestId('backorder-heading')).toBeInTheDocument();
    expect(screen.getByText(/Ingresá un pedido o SKU/i)).toBeInTheDocument();
  });

  it('con pedidoId renderiza tabla con BO', async () => {
    const fx = [
      {
        id: 'bo-1',
        pedidoId: 'pedido-x1',
        pedidoLineaId: 'line-1',
        sku: 'SKU-001',
        qtyPendiente: 10,
        qtyCumplida: 0,
        createdAt: new Date(now - 5 * 86400000).toISOString(),
        resolvedAt: null,
      },
    ];
    vi.stubGlobal('fetch', vi.fn(async () => okResponse({ data: fx, total: 1 })));
    const ui = await BackorderPage({
      searchParams: Promise.resolve({ pedidoId: 'pedido-x1' }),
    });
    render(ui);
    expect(screen.getByText('SKU-001')).toBeInTheDocument();
  });

  it('con pedidoId sin data -> empty', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okResponse({ data: [], total: 0 })));
    const ui = await BackorderPage({
      searchParams: Promise.resolve({ pedidoId: 'pedido-x1' }),
    });
    render(ui);
    expect(screen.getByText(/Sin backorders abiertos/i)).toBeInTheDocument();
  });

  it('con pedidoId invalido 404 -> empty', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => failResponse(404, { error: 'not_found' })));
    const ui = await BackorderPage({
      searchParams: Promise.resolve({ pedidoId: 'pedido-x1' }),
    });
    render(ui);
    // R24 P5.C: EmptyState copy = "Sin backorders" + description "El filtro no devolvió resultados".
    expect(screen.getByText(/El filtro no devolvió resultados/i)).toBeInTheDocument();
  });

  it('401 renderiza ErrorState', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => failResponse(401, { error: 'unauthorized' })));
    const ui = await BackorderPage({
      searchParams: Promise.resolve({ pedidoId: 'pedido-x1' }),
    });
    render(ui);
    // R24 P5.C: ErrorState usa role="alert" por aria-live.
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});
