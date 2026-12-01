import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import RepartoPage from '../app/reparto/page';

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

const FIXTURE_DETAIL = {
  reparto: {
    id: 'reparto-x1',
    ruta: 'RUTA-A',
    choferId: 'pablo',
    fechaSalida: '2026-12-02',
    state: 'planificado',
    createdAt: '2026-12-01T08:00:00.000Z',
  },
  items: [
    {
      id: 'ritem-1',
      repartoId: 'reparto-x1',
      stockAsignadoId: 'asig-1',
      qtyAEntregar: 3,
      qtyEntregada: 0,
      entregadoAt: null,
    },
  ],
};

describe('RepartoPage', () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('sin id muestra form de nuevo reparto y mensaje de busqueda', async () => {
    const ui = await RepartoPage({ searchParams: Promise.resolve({}) });
    render(ui);
    expect(screen.getByText('Reparto')).toBeInTheDocument();
    expect(screen.getByText(/Nuevo reparto/i)).toBeInTheDocument();
  });

  it('con id muestra el detalle con items y boton entregar', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okResponse(FIXTURE_DETAIL)));
    const ui = await RepartoPage({
      searchParams: Promise.resolve({ id: 'reparto-x1' }),
    });
    render(ui);
    // "reparto-x1" aparece dentro de <code>: usamos busqueda por partial.
    expect(screen.getByText(/reparto-x1/)).toBeInTheDocument();
    // "RUTA-A" esta dentro de <li>Ruta: RUTA-A</li> (mezclado): matcher partial.
    expect(screen.getByText(/RUTA-A/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Entregar/i })).toBeInTheDocument();
  });

  it('item entregado muestra texto y no boton', async () => {
    const delivered = {
      ...FIXTURE_DETAIL,
      items: [
        {
          ...FIXTURE_DETAIL.items[0]!,
          qtyEntregada: 3,
          entregadoAt: '2026-12-02T10:00:00.000Z',
        },
      ],
    };
    vi.stubGlobal('fetch', vi.fn(async () => okResponse(delivered)));
    const ui = await RepartoPage({
      searchParams: Promise.resolve({ id: 'reparto-x1' }),
    });
    render(ui);
    // "entregado" aparece en header y como marker; usamos getAllByText + sin boton Entregar.
    expect(screen.getAllByText(/entregado/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole('button', { name: /Entregar/i })).toBeNull();
  });

  it('flash=created muestra alert success', async () => {
    const ui = await RepartoPage({
      searchParams: Promise.resolve({ flash: 'created' }),
    });
    render(ui);
    expect(screen.getByText(/Reparto creado/i)).toBeInTheDocument();
  });
});
