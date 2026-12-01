import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import WaitlistPage from '../app/lista-de-espera/page';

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

const FIXTURE = [
  {
    id: 'wl-1',
    vendedorId: 'v1',
    clienteId: 'c1',
    items: [{ sku: 'SKU-001', cantidad: 1, precioUnitario: 100 }],
    notas: null,
    createdAt: '2026-12-01T09:00:00.000Z',
    materializedAt: null,
    materializedPedidoId: null,
  },
];

describe('WaitlistPage', () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('muestra la regla I3 inviolable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okResponse({ data: [], total: 0 })));
    const ui = await WaitlistPage({ searchParams: Promise.resolve({}) });
    render(ui);
    // Texto esta roto por <em>; usamos matcher flexible por regex de parte.
    expect(screen.getByText(/reserva stock/i)).toBeInTheDocument();
  });

  it('lista waitlists con boton "Promover a pedido"', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okResponse({ data: FIXTURE, total: 1 })));
    const ui = await WaitlistPage({ searchParams: Promise.resolve({}) });
    render(ui);
    expect(screen.getByText('wl-1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Promover a pedido/i })).toBeInTheDocument();
  });

  it('empty state cuando no hay waitlists', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okResponse({ data: [], total: 0 })));
    const ui = await WaitlistPage({ searchParams: Promise.resolve({}) });
    render(ui);
    expect(screen.getByText(/Sin waitlists/i)).toBeInTheDocument();
  });

  it('flash=materialized muestra link al pedido creado', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okResponse({ data: [], total: 0 })));
    const ui = await WaitlistPage({
      searchParams: Promise.resolve({ flash: 'materialized', flash_pedido: 'pedido-new' }),
    });
    render(ui);
    expect(screen.getByText(/Pedido creado desde waitlist/i)).toBeInTheDocument();
    expect(screen.getByText('pedido-new')).toBeInTheDocument();
  });

  it('error panel si 401', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => failResponse(401, { error: 'unauthorized' })));
    const ui = await WaitlistPage({ searchParams: Promise.resolve({}) });
    render(ui);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});
