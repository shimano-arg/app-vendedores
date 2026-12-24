import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import PedidosPage from '../app/pedidos/page';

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
    vendedorId: 'vdr-1',
    clienteId: 'cli-100',
    state: 'pending',
    createdAt: '2026-11-30T12:00:00.000Z',
    lineas: [
      { sku: 'SKU-001', cantidad: 2, precioUnitario: 500 },
      { sku: 'SKU-002', cantidad: 1, precioUnitario: 1200 },
    ],
  },
  {
    id: 'pedido-x2',
    vendedorId: 'vdr-1',
    clienteId: 'cli-200',
    state: 'confirmed',
    createdAt: '2026-12-01T09:00:00.000Z',
    lineas: [{ sku: 'SKU-003', cantidad: 5, precioUnitario: 300 }],
  },
];

describe('PedidosPage', () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('muestra alert cuando el API responde 401', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => failResponse(401, { error: 'unauthorized', code: 'missing_token' })),
    );
    const ui = await PedidosPage({ searchParams: Promise.resolve({}) });
    render(ui);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('renderiza la lista de pedidos con estado y lineas', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        okResponse({ data: FIXTURE_PEDIDOS, total: FIXTURE_PEDIDOS.length }),
      ),
    );
    const ui = await PedidosPage({ searchParams: Promise.resolve({}) });
    render(ui);
    expect(screen.getByText('Pedidos')).toBeInTheDocument();
    expect(screen.getByText('pedido-x1')).toBeInTheDocument();
    expect(screen.getByText('pedido-x2')).toBeInTheDocument();
    expect(screen.getByText('cli-100')).toBeInTheDocument();
    // badges case-insensitive uppercase style
    const badges = screen.getAllByText(/pending|confirmed/i);
    expect(badges.length).toBeGreaterThanOrEqual(2);
  });

  it('filtra por state via searchParams', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        okResponse({ data: FIXTURE_PEDIDOS, total: FIXTURE_PEDIDOS.length }),
      ),
    );
    const ui = await PedidosPage({
      searchParams: Promise.resolve({ state: 'confirmed' }),
    });
    render(ui);
    expect(screen.getByText('pedido-x2')).toBeInTheDocument();
    expect(screen.queryByText('pedido-x1')).toBeNull();
  });

  it('empty state cuando filtro no matchea', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => okResponse({ data: FIXTURE_PEDIDOS, total: 2 })),
    );
    const ui = await PedidosPage({
      searchParams: Promise.resolve({ state: 'invoiced' }),
    });
    render(ui);
    // R24 P5.C: EmptyState con copy "Sin resultados" + "Ajustá los filtros...".
    expect(screen.getByText(/Sin resultados/i)).toBeInTheDocument();
  });

  it('muestra flash success cuando flash=created', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => okResponse({ data: FIXTURE_PEDIDOS, total: 2 })),
    );
    const ui = await PedidosPage({
      searchParams: Promise.resolve({ flash: 'created', flash_pedido: 'pedido-x1' }),
    });
    render(ui);
    expect(screen.getByText(/Pedido creado/i)).toBeInTheDocument();
  });
});
