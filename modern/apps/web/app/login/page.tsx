/**
 * R20 Frente A — /login real.
 *
 * Form client-side que:
 *   1. Pide email + password.
 *   2. Llama signInWithEmailAndPassword contra Firebase Auth (emulator
 *      en staging local, prod Firebase si se configurara).
 *   3. Obtiene idToken.
 *   4. POST /api/session con { idToken } para setear cookie sv_token.
 *   5. router.replace(next ?? '/inicio').
 *
 * Boton "Usar cuenta sintetica" (visible solo si NEXT_PUBLIC_APP_ENV=dev)
 * precarga el email sintetico documentado y deja al usuario pegar el
 * password que staging-local:create-user imprimio en stdout.
 *
 * NO imprime password ni idToken en consola ni DOM.
 */

'use client';

import { useCallback, useState, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { getFirebaseAuth, isDevEmulator } from '../../src/firebase/auth-client';

const SYNTH_EMAIL_HINT = 'synthetic+admin@test.local';

export default function LoginPage() {
  const router = useRouter();
  const search = useSearchParams();
  const next = (search?.get('next') ?? '/inicio') || '/inicio';

  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  // isDevEmulator() lee NEXT_PUBLIC_* en build time; en SSR y cliente
  // devuelve el mismo valor, por lo que no necesita effect ni state.
  const devMode = isDevEmulator();

  const handleSubmit = useCallback(
    async (ev: FormEvent<HTMLFormElement>) => {
      ev.preventDefault();
      setSubmitting(true);
      setError(null);
      try {
        const auth = getFirebaseAuth();
        const cred = await signInWithEmailAndPassword(auth, email, password);
        const idToken = await cred.user.getIdToken();
        const res = await fetch('/api/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken }),
          credentials: 'include',
        });
        if (!res.ok) {
          throw new Error(`session_cookie_failed_${res.status}`);
        }
        // Sanitiza "next" para evitar open-redirect.
        const safeNext = next.startsWith('/') && !next.startsWith('//') ? next : '/inicio';
        router.replace(safeNext);
      } catch (e: unknown) {
        // Nunca loguear la excepcion completa (puede incluir password si
        // algun navegador falla raro). Mostrar un mensaje generico.
        const message =
          e instanceof Error && typeof e.message === 'string'
            ? mapFirebaseError(e.message)
            : 'Error de autenticacion';
        setError(message);
      } finally {
        setSubmitting(false);
      }
    },
    [email, password, next, router],
  );

  const prefillSynthetic = useCallback(() => {
    setEmail(SYNTH_EMAIL_HINT);
    setError(null);
  }, []);

  return (
    <section
      data-testid="login-section"
      style={{
        padding: '2rem',
        maxWidth: 480,
        margin: '3rem auto',
        border: '1px solid #ddd',
        borderRadius: 8,
        background: '#fff',
      }}
    >
      <h1 style={{ margin: 0, fontSize: '1.4rem' }}>Iniciar sesion</h1>
      <p style={{ color: '#666', margin: '0.75rem 0' }}>
        Requiere cuenta Shimano. La sesion queda en cookie HttpOnly
        (<code>sv_token</code>) que gatea las rutas internas.
      </p>
      <p style={{ color: '#888', fontSize: 14 }}>
        Volveras a: <code data-testid="login-next">{next}</code>
      </p>

      <form
        onSubmit={handleSubmit}
        style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}
      >
        <label>
          Email
          <input
            type="email"
            name="email"
            data-testid="login-email"
            required
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={submitting}
            style={{ display: 'block', padding: '0.5rem', width: '100%', minHeight: 44 }}
          />
        </label>
        <label>
          Contrasena
          <input
            type="password"
            name="password"
            data-testid="login-password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={submitting}
            style={{ display: 'block', padding: '0.5rem', width: '100%', minHeight: 44 }}
          />
        </label>

        {error ? (
          <div
            role="alert"
            data-testid="login-error"
            style={{
              padding: '0.5rem',
              background: '#fee',
              color: '#900',
              border: '1px solid #f99',
              borderRadius: 4,
            }}
          >
            {error}
          </div>
        ) : null}

        <button
          type="submit"
          data-testid="login-submit"
          disabled={submitting}
          style={{
            padding: '0.5rem 1rem',
            minHeight: 44,
            background: '#111',
            color: '#fff',
            border: 0,
            cursor: submitting ? 'wait' : 'pointer',
            opacity: submitting ? 0.7 : 1,
          }}
        >
          {submitting ? 'Ingresando...' : 'Ingresar'}
        </button>

        {devMode ? (
          <button
            type="button"
            data-testid="login-synth"
            onClick={prefillSynthetic}
            style={{
              padding: '0.5rem 1rem',
              minHeight: 44,
              background: '#fff',
              color: '#111',
              border: '1px solid #bbb',
              cursor: 'pointer',
              fontSize: 13,
            }}
          >
            Precargar email de cuenta sintetica (solo dev)
          </button>
        ) : null}
      </form>

      {devMode ? (
        <p style={{ color: '#888', marginTop: '1rem', fontSize: 12 }}>
          Modo DEV con emulator. Credenciales sinteticas se crean con{' '}
          <code>pnpm staging:local:create-user</code>.
        </p>
      ) : null}
    </section>
  );
}

function mapFirebaseError(message: string): string {
  if (message.includes('auth/invalid-credential')) return 'Credenciales invalidas';
  if (message.includes('auth/user-not-found')) return 'Usuario no encontrado';
  if (message.includes('auth/wrong-password')) return 'Contrasena incorrecta';
  if (message.includes('auth/invalid-email')) return 'Email invalido';
  if (message.includes('auth/too-many-requests')) return 'Demasiados intentos, probar mas tarde';
  if (message.includes('auth/network-request-failed'))
    return 'Error de red al contactar Firebase Auth. Esta el emulator corriendo?';
  if (message.includes('session_cookie_failed'))
    return 'No se pudo setear la cookie de sesion';
  return 'Error de autenticacion';
}
