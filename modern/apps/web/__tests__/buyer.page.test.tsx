import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import BuyerPage from '../app/buyer/page';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const okResponse = (body: unknown): Response =>
  ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const failResponse = (status: number, body: unknown): Response =>
  ({ ok: false, status, json: async () => body }) as unknown as Response;

describe('BuyerPage', () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('muestra alert si API responde 401', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => failResponse(401, { error: 'unauthorized', code: 'missing_token' })),
    );
    const ui = await BuyerPage();
    render(ui);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('renderiza listado cuando API responde 200', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        okResponse({
          data: [
            {
              cardCode: 'BUYER-FX-001',
              cardName: 'Comprador Demo 1',
              provincia: 'Buenos Aires',
              montoTotal24m: 500000,
              facturasCount24m: 7,
              ultimaCompra: '2026-11-05',
              diasDesdeUltima: 25,
            },
          ],
          total: 1,
          limit: 100,
          offset: 0,
        }),
      ),
    );
    const ui = await BuyerPage();
    render(ui);
    // R24 P5.D: h1 renombrado "Buyer" → "Comprador" (match legacy pane).
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/Comprador/);
    expect(screen.getByText('BUYER-FX-001')).toBeInTheDocument();
    expect(screen.getByText('Comprador Demo 1')).toBeInTheDocument();
  });
});
