import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import UsuariosPage from '../app/usuarios/page';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
// R24 P1.A-i: getAuthToken ahora se invoca; mock para corrida pura vitest.
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (_k: string) => undefined }),
}));

const okResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    json: async () => body,
  }) as unknown as Response;

const failResponse = (status: number, body: unknown): Response =>
  ({
    ok: false,
    status,
    json: async () => body,
  }) as unknown as Response;

describe('UsuariosPage', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('muestra alert si API responde 401', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => failResponse(401, { error: 'unauthorized', code: 'missing_token' })),
    );
    const ui = await UsuariosPage();
    render(ui);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText(/No se pudo cargar/i)).toBeInTheDocument();
  });

  it('muestra alert si API responde 403', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => failResponse(403, { error: 'forbidden' })),
    );
    const ui = await UsuariosPage();
    render(ui);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText(/rol.*admin/i)).toBeInTheDocument();
  });

  it('renderiza tabla con usuarios si API responde 200', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        okResponse({
          data: [
            {
              uid: 'uid-admin-1',
              email: 'admin@example.test',
              displayName: 'Admin 1',
              role: 'admin',
              vendorKey: null,
              active: true,
              lastLoginAt: null,
            },
            {
              uid: 'uid-vendedor-1',
              email: null,
              displayName: 'Vendedor 1',
              role: 'vendedor',
              vendorKey: 'vendedor-1',
              active: true,
              lastLoginAt: null,
            },
          ],
          total: 2,
          limit: 100,
          offset: 0,
        }),
      ),
    );
    const ui = await UsuariosPage();
    render(ui);
    expect(screen.getByRole('heading', { name: 'Usuarios', level: 1 })).toBeInTheDocument();
    expect(screen.getByText('uid-admin-1')).toBeInTheDocument();
    expect(screen.getByText('uid-vendedor-1')).toBeInTheDocument();
    expect(screen.getByText('vendedor-1')).toBeInTheDocument();
  });

  it('muestra total correcto', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        okResponse({
          data: [],
          total: 42,
          limit: 100,
          offset: 0,
        }),
      ),
    );
    const ui = await UsuariosPage();
    render(ui);
    expect(screen.getByText('42')).toBeInTheDocument();
  });

  it('muestra guion em (—) para campos null', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        okResponse({
          data: [
            {
              uid: 'uid-x',
              email: null,
              displayName: null,
              role: 'admin',
              vendorKey: null,
              active: true,
              lastLoginAt: null,
            },
          ],
          total: 1,
          limit: 100,
          offset: 0,
        }),
      ),
    );
    const ui = await UsuariosPage();
    render(ui);
    // Varios "—" (3+ celdas): email, nombre, vendedor.
    const dashes = screen.getAllByText('—');
    expect(dashes.length).toBeGreaterThanOrEqual(3);
  });

  it('muestra si/no en columna Activo', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        okResponse({
          data: [
            {
              uid: 'uid-a',
              email: null,
              displayName: 'A',
              role: 'admin',
              vendorKey: null,
              active: true,
              lastLoginAt: null,
            },
            {
              uid: 'uid-b',
              email: null,
              displayName: 'B',
              role: 'reader',
              vendorKey: null,
              active: false,
              lastLoginAt: null,
            },
          ],
          total: 2,
          limit: 100,
          offset: 0,
        }),
      ),
    );
    const ui = await UsuariosPage();
    render(ui);
    expect(screen.getByText('Sí')).toBeInTheDocument();
    expect(screen.getByText('No')).toBeInTheDocument();
  });
});
