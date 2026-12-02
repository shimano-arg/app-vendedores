import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import PermisosPage from '../app/permisos/page';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
// R24 P1.A-i: getAuthToken ahora se invoca en el render; mock para
// que corra fuera del request scope Next.js.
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

const SAMPLE_PERMS = [
  {
    id: 'p1',
    resource: 'clientes' as const,
    action: 'read' as const,
    role: 'reader' as const,
    vendorScoped: false,
  },
  {
    id: 'p2',
    resource: 'clientes' as const,
    action: 'update' as const,
    role: 'vendedor' as const,
    vendorScoped: true,
  },
  {
    id: 'p3',
    resource: 'usuarios' as const,
    action: 'delete' as const,
    role: 'admin' as const,
    vendorScoped: false,
  },
];

describe('PermisosPage', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('muestra alert si API 401', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => failResponse(401, { error: 'unauthorized' })),
    );
    const ui = await PermisosPage();
    render(ui);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('agrupa permisos por resource', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        okResponse({
          data: SAMPLE_PERMS,
          total: 3,
          limit: 200,
          offset: 0,
        }),
      ),
    );
    const ui = await PermisosPage();
    render(ui);
    // R24 P5.E: cada recurso ahora es una Card con título (div, no h2)
    // envuelto en data-testid=permisos-grupo-<recurso>.
    expect(document.querySelector('[data-testid="permisos-grupo-clientes"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="permisos-grupo-usuarios"]')).toBeTruthy();
  });

  it('muestra vendor-scoped vs global', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        okResponse({
          data: SAMPLE_PERMS,
          total: 3,
          limit: 200,
          offset: 0,
        }),
      ),
    );
    const ui = await PermisosPage();
    render(ui);
    expect(screen.getAllByText('vendor-scoped').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('global').length).toBeGreaterThanOrEqual(1);
  });

  it('muestra total correcto', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        okResponse({
          data: SAMPLE_PERMS,
          total: 33,
          limit: 200,
          offset: 0,
        }),
      ),
    );
    const ui = await PermisosPage();
    render(ui);
    expect(screen.getByText('33')).toBeInTheDocument();
  });

  it('con data=[] no renderiza secciones', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        okResponse({
          data: [],
          total: 0,
          limit: 200,
          offset: 0,
        }),
      ),
    );
    const ui = await PermisosPage();
    render(ui);
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    expect(screen.getByText('0')).toBeInTheDocument();
  });
});
