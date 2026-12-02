import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';

// Mocks previo al import (R24 P5.E: la page ahora propaga Bearer token
// via getAuthToken() y usa Server Actions que requieren next/cache).
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (_k: string) => undefined }),
}));
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
}));

import NotificationsPage from '../app/notifications/page';
import { FIXTURE_NOTIFICATIONS } from '@shimano/shared';

const originalFetch = global.fetch;

describe('NotificationsPage', () => {
  beforeEach(() => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: FIXTURE_NOTIFICATIONS,
        total: FIXTURE_NOTIFICATIONS.length,
        limit: 50,
        offset: 0,
      }),
    } as Response);
  });
  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('muestra heading principal', async () => {
    const ui = await NotificationsPage({ searchParams: Promise.resolve({}) });
    render(ui);
    expect(screen.getByRole('heading', { name: /Notificaciones/i, level: 1 })).toBeInTheDocument();
  });

  it('renderiza la tabla con notificaciones del fixture', async () => {
    const ui = await NotificationsPage({ searchParams: Promise.resolve({}) });
    render(ui);
    // Titles del fixture:
    expect(screen.getByText(/Nueva waitlist cargada por VDE/)).toBeInTheDocument();
    expect(screen.getByText(/Rendicion aprobada/)).toBeInTheDocument();
  });

  it('muestra selector de state con 4 opciones + default', async () => {
    const ui = await NotificationsPage({ searchParams: Promise.resolve({}) });
    render(ui);
    const states = screen.getByLabelText(/Estado/i) as HTMLSelectElement;
    expect(Array.from(states.options).map((o) => o.value)).toEqual(
      expect.arrayContaining(['', 'queued', 'sent', 'failed', 'skipped']),
    );
  });

  it('muestra selector de channel con 3 opciones + default', async () => {
    const ui = await NotificationsPage({ searchParams: Promise.resolve({}) });
    render(ui);
    const ch = screen.getByLabelText(/Canal/i) as HTMLSelectElement;
    expect(Array.from(ch.options).map((o) => o.value)).toEqual(
      expect.arrayContaining(['', 'email', 'in_app', 'push']),
    );
  });

  it('muestra error si la API falla', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
    } as Response);
    const ui = await NotificationsPage({ searchParams: Promise.resolve({}) });
    render(ui);
    expect(screen.getByRole('alert')).toHaveTextContent(/API 503/);
  });

  it('muestra error "payload_invalido" con shape no esperado', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ invalid: true }),
    } as Response);
    const ui = await NotificationsPage({ searchParams: Promise.resolve({}) });
    render(ui);
    expect(screen.getByRole('alert')).toHaveTextContent(/payload_invalido/);
  });

  it('pasa filtros state+channel en la URL', async () => {
    const mock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: [], total: 0, limit: 50, offset: 0 }),
    } as Response);
    global.fetch = mock;
    const ui = await NotificationsPage({
      searchParams: Promise.resolve({ state: 'queued', channel: 'email' }),
    });
    render(ui);
    expect(mock).toHaveBeenCalledOnce();
    const url = mock.mock.calls[0]![0] as string;
    expect(url).toContain('state=queued');
    expect(url).toContain('channel=email');
  });
});
