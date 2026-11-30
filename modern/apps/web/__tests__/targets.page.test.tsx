import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import TargetsPage from '../app/targets/page';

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
  beforeEach(() => vi.resetAllMocks());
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
});
