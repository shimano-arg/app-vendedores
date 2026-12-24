import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import ForecastPage from '../app/forecast/page';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const okResponse = (body: unknown): Response =>
  ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const failResponse = (status: number, body: unknown): Response =>
  ({ ok: false, status, json: async () => body }) as unknown as Response;

describe('ForecastPage', () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('403 muestra mensaje de admin', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => failResponse(403, { error: 'forbidden' })),
    );
    const ui = await ForecastPage();
    render(ui);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText(/admin/i)).toBeInTheDocument();
  });

  it('renderiza con corrida vigente y subfamilias', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        okResponse({
          data: [
            {
              subfamiliaSlug: 'fx-reels',
              subfamilia: 'FX Reels',
              approach: 'demo',
              wape: 0.28,
              horizon: 6,
              nPoints: 6,
            },
          ],
          total: 1,
          limit: 200,
          offset: 0,
          run: {
            versionId: 'fx-v1',
            approach: 'demo',
            generatedAt: '2026-11-30T05:00:00.000Z',
            isCurrent: true,
            wapeMedian: 0.42,
            nSubfamilias: 1,
            nWapeLt03: 0,
            nWapeLt05: 1,
          },
        }),
      ),
    );
    const ui = await ForecastPage();
    render(ui);
    expect(screen.getByText('Forecast')).toBeInTheDocument();
    expect(screen.getByText(/fx-v1/)).toBeInTheDocument();
    expect(screen.getByText('FX Reels')).toBeInTheDocument();
  });

  it('renderiza "sin corrida vigente" cuando run=null', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        okResponse({ data: [], total: 0, limit: 200, offset: 0, run: null }),
      ),
    );
    const ui = await ForecastPage();
    render(ui);
    expect(screen.getByText(/Sin corrida vigente/i)).toBeInTheDocument();
  });
});
