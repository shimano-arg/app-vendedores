/**
 * R20 Frente A — unit tests para /login.
 *
 * Valida:
 *   - Render del formulario (email + password + submit).
 *   - Boton "precargar sintetica" visible solo cuando APP_ENV=dev con emulator.
 *   - submit llama signInWithEmailAndPassword con los valores ingresados.
 *   - En error muestra mensaje legible.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

// Mockear next/navigation
const mockReplace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    replace: mockReplace,
    push: vi.fn(),
    refresh: vi.fn(),
  }),
  useSearchParams: () => ({
    get: (k: string) => (k === 'next' ? '/inicio' : null),
  }),
}));

// Mockear firebase/auth
const mockSignIn = vi.fn();
vi.mock('firebase/auth', () => ({
  signInWithEmailAndPassword: (auth: unknown, email: string, password: string) =>
    mockSignIn(auth, email, password),
}));

// Mockear auth-client
vi.mock('../src/firebase/auth-client', () => ({
  getFirebaseAuth: () => ({ __fake: true }),
  isDevEmulator: () => true,
}));

// Global fetch stub
const mockFetch = vi.fn();
beforeEach(() => {
  mockReplace.mockReset();
  mockSignIn.mockReset();
  mockFetch.mockReset();
  global.fetch = mockFetch as unknown as typeof fetch;
});

describe('LoginPage', () => {
  it('muestra inputs email, password y boton submit', async () => {
    const { default: LoginPage } = await import('../app/login/page');
    render(<LoginPage />);
    expect(screen.getByTestId('login-email')).toBeInTheDocument();
    expect(screen.getByTestId('login-password')).toBeInTheDocument();
    expect(screen.getByTestId('login-submit')).toBeInTheDocument();
  });

  it('en dev muestra el boton de cuenta sintetica', async () => {
    const { default: LoginPage } = await import('../app/login/page');
    render(<LoginPage />);
    expect(screen.getByTestId('login-synth')).toBeInTheDocument();
  });

  it('submit llama signInWithEmailAndPassword + POST /api/session', async () => {
    const { default: LoginPage } = await import('../app/login/page');
    mockSignIn.mockResolvedValueOnce({
      user: { getIdToken: async () => 'id-token-fake' },
    });
    mockFetch.mockResolvedValueOnce({ ok: true, status: 204 } as Response);
    render(<LoginPage />);
    const email = screen.getByTestId('login-email') as HTMLInputElement;
    const password = screen.getByTestId('login-password') as HTMLInputElement;
    fireEvent.change(email, { target: { value: 'test@test.local' } });
    fireEvent.change(password, { target: { value: 'password123' } });
    fireEvent.click(screen.getByTestId('login-submit'));
    await waitFor(() => {
      expect(mockSignIn).toHaveBeenCalledWith(
        { __fake: true },
        'test@test.local',
        'password123',
      );
    });
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/session',
        expect.objectContaining({
          method: 'POST',
          credentials: 'include',
        }),
      );
    });
    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith('/inicio');
    });
  });

  it('error de auth muestra mensaje legible', async () => {
    const { default: LoginPage } = await import('../app/login/page');
    mockSignIn.mockRejectedValueOnce(
      new Error('Firebase: Error (auth/invalid-credential)'),
    );
    render(<LoginPage />);
    fireEvent.change(screen.getByTestId('login-email'), {
      target: { value: 'x@y.local' },
    });
    fireEvent.change(screen.getByTestId('login-password'), {
      target: { value: 'wrong' },
    });
    fireEvent.click(screen.getByTestId('login-submit'));
    await waitFor(() => {
      expect(screen.getByTestId('login-error')).toHaveTextContent(
        /Credenciales inv[aá]lidas/i,
      );
    });
    expect(mockReplace).not.toHaveBeenCalled();
  });
});
