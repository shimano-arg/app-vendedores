import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import TargetsPage from '../app/targets/page';
import TargetsByVendedorPage from '../app/targets/[vendedorId]/page';
import { getAuthToken } from '../lib/auth-token';

vi.mock('../lib/auth-token', () => ({
  getAuthToken: vi.fn(),
}));

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const okResponse = (body: unknown): Response =>
  ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const failResponse = (status: number, body: unknown): Response =>
  ({ ok: false, status, json: async () => body }) as unknown as Response;

describe('TargetsPage', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getAuthToken).mockResolvedValue(undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('alert si API responde 401', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => failResponse(401, { error: 'unauthorized', code: 'missing_token' })),
    );
    const ui = await TargetsPage();
    render(ui);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('renderiza tabla con fixture', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        okResponse({
          data: [
            {
              vendedorId: 'vendedor-1',
              year: 2026,
              month: 10,
              targetArs: 3000000,
              targetByFamily: { REEL: 1500000, CANAS: 1000000, LINEAS: 500000 },
              targetVisitas: 30,
              updatedBy: 'u',
              updatedByEmail: 'u@example.test',
              legacyDocId: 'VENDEDOR_1_2026_10',
            },
          ],
          total: 1,
          limit: 100,
          offset: 0,
        }),
      ),
    );
    const ui = await TargetsPage();
    render(ui);
    expect(screen.getByText('Targets')).toBeInTheDocument();
    expect(screen.getByText('vendedor-1')).toBeInTheDocument();
    expect(screen.getByText('Nov')).toBeInTheDocument();
  });

  it('propaga el token SSR al listado y al detalle por vendedor', async () => {
    vi.mocked(getAuthToken).mockResolvedValue('ssr-token');
    const fetchMock = vi.fn(async () =>
      okResponse({
        data: [],
        total: 0,
        limit: 200,
        offset: 0,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await TargetsPage();
    await TargetsByVendedorPage({ params: Promise.resolve({ vendedorId: 'vde-1' }) });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('/targets?limit=200'),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer ssr-token' }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('/targets?vendedorId=vde-1&limit=200'),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer ssr-token' }),
      }),
    );
  });

  it('muestra visitas aunque el target monetario sea cero', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        okResponse({
          data: [
            {
              vendedorId: 'vendedor-3',
              year: 2026,
              month: 11,
              targetArs: 0,
              targetByFamily: { REEL: null, CANAS: null, LINEAS: null },
              targetVisitas: 20,
              updatedBy: 'u',
              updatedByEmail: null,
              legacyDocId: 'VENDEDOR_3_2026_11',
            },
          ],
          total: 1,
          limit: 100,
          offset: 0,
        }),
      ),
    );

    const ui = await TargetsPage();
    render(ui);
    expect(screen.getByText('vendedor-3')).toBeInTheDocument();
    const row = screen.getByTestId('target-row-vendedor-3-2026-11');
    expect(within(row).getByText('$ 0')).toBeInTheDocument();
    expect(within(row).getByText('20')).toBeInTheDocument();
  });
});
