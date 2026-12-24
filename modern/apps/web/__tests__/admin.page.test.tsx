import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import AdminHome from '../app/admin/page';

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

describe('AdminHome', () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('con probe 200 muestra alert de rol admin', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okResponse({ data: [], total: 0 })));
    const ui = await AdminHome();
    render(ui);
    expect(screen.getByText(/Sesi[oó]n con rol admin/i)).toBeInTheDocument();
  });

  it('con probe 403 muestra alert de no admin', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => failResponse(403, { error: 'forbidden' })));
    const ui = await AdminHome();
    render(ui);
    expect(screen.getByText(/No sos admin/i)).toBeInTheDocument();
  });

  it('con 401 renderiza ErrorPanel', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => failResponse(401, { error: 'unauthorized' })));
    const ui = await AdminHome();
    render(ui);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('renderiza tarjetas de secciones', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okResponse({ data: [], total: 0 })));
    const ui = await AdminHome();
    render(ui);
    // Hay 2 links que matchean Usuarios (/admin/usuarios y /usuarios alias)
    // y 2 para Permisos. Usamos href para la verificacion exacta.
    const links = screen.getAllByRole('link');
    const hrefs = links.map((l) => l.getAttribute('href'));
    expect(hrefs).toContain('/admin/usuarios');
    expect(hrefs).toContain('/admin/permisos');
  });
});
