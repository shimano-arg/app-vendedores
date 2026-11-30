import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import SeguimientoPage from '../app/seguimiento/page';
import { FIXTURE_VISITS } from '@shimano/shared';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

/**
 * Stub de global fetch. Devuelve el shape del API real + paginacion.
 */
const originalFetch = global.fetch;

describe('SeguimientoPage', () => {
  beforeEach(() => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: FIXTURE_VISITS,
        total: FIXTURE_VISITS.length,
        limit: 50,
        offset: 0,
      }),
    } as Response);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('muestra el heading principal', async () => {
    const ui = await SeguimientoPage({ searchParams: Promise.resolve({}) });
    render(ui);
    expect(screen.getByRole('heading', { name: /Seguimiento comercial/i, level: 1 })).toBeInTheDocument();
  });

  it('renderiza al menos una visita del fixture', async () => {
    const ui = await SeguimientoPage({ searchParams: Promise.resolve({}) });
    render(ui);
    // Las tiendas del fixture:
    expect(screen.getByText(/Tienda Demo Alpha/)).toBeInTheDocument();
  });

  it('muestra formulario de filtro con vendedorId + interactionType', async () => {
    const ui = await SeguimientoPage({ searchParams: Promise.resolve({}) });
    render(ui);
    expect(screen.getByLabelText(/Filtrar por vendedor/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Tipo de interaccion/i)).toBeInTheDocument();
  });

  it('muestra formulario de alta (demo)', async () => {
    const ui = await SeguimientoPage({ searchParams: Promise.resolve({}) });
    render(ui);
    // Cliente ID aparece 1 sola vez (en el form de alta).
    expect(screen.getByPlaceholderText(/Cliente ID/i)).toBeInTheDocument();
    // Vendedor ID aparece en filtro + alta -> getAllByPlaceholderText.
    const vendInputs = screen.getAllByPlaceholderText(/Vendedor ID/i);
    expect(vendInputs.length).toBeGreaterThanOrEqual(1);
    expect(screen.getByPlaceholderText(/^Tienda$/i)).toBeInTheDocument();
  });

  it('muestra mensaje de error si la API no responde 200', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
    } as Response);
    const ui = await SeguimientoPage({ searchParams: Promise.resolve({}) });
    render(ui);
    expect(screen.getByRole('alert')).toHaveTextContent(/API 500/);
  });

  it('muestra error "payload_invalido" si el JSON no cumple el schema', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ wrong: 'shape' }),
    } as Response);
    const ui = await SeguimientoPage({ searchParams: Promise.resolve({}) });
    render(ui);
    expect(screen.getByRole('alert')).toHaveTextContent(/payload_invalido/);
  });

  it('envia parametros de filtro a la URL del API', async () => {
    const mock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: [], total: 0, limit: 50, offset: 0 }),
    } as Response);
    global.fetch = mock;
    const ui = await SeguimientoPage({
      searchParams: Promise.resolve({ vendedorId: 'vendedor-1', interactionType: 'contacto' }),
    });
    render(ui);
    expect(mock).toHaveBeenCalledOnce();
    const url = mock.mock.calls[0]![0] as string;
    expect(url).toContain('vendedorId=vendedor-1');
    expect(url).toContain('interactionType=contacto');
  });
});
