/**
 * R24 P5.E — /login visual legacy Shimano sobre design-system Apple.
 *
 * Replica el estilo del legacy (`index.html` §auth-overlay):
 *   - Overlay full-screen con background `login-bg.jpg` + gradiente oscuro.
 *   - Card centrada (max 420px) con logo Shimano arriba, titulo y subtitulo.
 *   - Form email + password con labels uppercase, submit "Iniciar sesion"
 *     en Apple blue pill.
 *   - Boton "Usar cuenta sintetica" solo en dev (NEXT_PUBLIC_APP_ENV=dev).
 *   - Link a politica de privacidad al pie.
 *
 * Preserva el flujo auth existente:
 *   1. signInWithEmailAndPassword (Firebase Auth, emulator en dev).
 *   2. POST /api/session con { idToken } para setear cookie sv_token.
 *   3. router.replace(next ?? '/inicio') sanitizado.
 *
 * Reglas duras:
 *   - Solo tokens del design-system (colors/radius/shadow/typography).
 *   - data-testid preservados para los specs existentes +
 *     login-form / login-logo / login-privacy nuevos.
 *   - No introducir libs UI nuevas.
 */

'use client';

import { useCallback, useState, type FormEvent, type CSSProperties } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { getFirebaseAuth, isDevEmulator } from '../../src/firebase/auth-client';
import { colors, radius, shadow, spacing, typography } from '../../src/design-system';

const SYNTH_EMAIL_HINT = 'synthetic+admin@test.local';

export default function LoginPage() {
  const router = useRouter();
  const search = useSearchParams();
  const next = (search?.get('next') ?? '/inicio') || '/inicio';

  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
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

  const overlayStyle: CSSProperties = {
    position: 'fixed',
    inset: 0,
    background:
      'linear-gradient(rgba(15,23,42,0.55), rgba(15,23,42,0.65)), url(/login-bg.jpg) center/cover no-repeat',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    overflowY: 'auto',
    fontFamily: typography.fontFamily,
  };

  const cardStyle: CSSProperties = {
    width: 'min(420px, 96vw)',
    background: colors.card,
    borderRadius: radius.lg,
    boxShadow: shadow.lg,
    padding: `${spacing['4xl']} ${spacing['3xl']}`,
    textAlign: 'center',
    color: colors.text,
  };

  const logoStyle: CSSProperties = {
    display: 'inline-block',
    marginBottom: spacing.xl,
    background: colors.card,
    padding: `${spacing.base} ${spacing.lg}`,
    borderRadius: radius.sm,
    boxShadow: shadow.sm,
  };

  const labelStyle: CSSProperties = {
    display: 'block',
    textAlign: 'left',
    fontSize: typography.sizes.sm,
    fontWeight: typography.weights.bold,
    color: colors.text,
    textTransform: 'uppercase',
    letterSpacing: typography.letterSpacing.wide,
    marginBottom: spacing.md,
    marginTop: spacing.lg,
  };

  const inputStyle: CSSProperties = {
    width: '100%',
    padding: '12px 14px',
    border: `1.5px solid ${colors.borderLight}`,
    borderRadius: radius.sm,
    fontSize: typography.sizes.base,
    fontFamily: typography.fontFamily,
    outline: 'none',
    boxSizing: 'border-box',
    background: colors.card,
    color: colors.text,
    minHeight: 44,
  };

  const submitStyle: CSSProperties = {
    width: '100%',
    marginTop: spacing.xl,
    padding: '12px 20px',
    border: 0,
    borderRadius: radius.pill,
    background: colors.primary,
    color: '#ffffff',
    fontSize: typography.sizes.base,
    fontWeight: typography.weights.bold,
    cursor: submitting ? 'wait' : 'pointer',
    opacity: submitting ? 0.7 : 1,
    minHeight: 44,
    fontFamily: typography.fontFamily,
    letterSpacing: '0.02em',
  };

  const synthBtnStyle: CSSProperties = {
    width: '100%',
    marginTop: spacing.base,
    padding: '10px 16px',
    border: `1px solid ${colors.borderLight}`,
    borderRadius: radius.pill,
    background: colors.card,
    color: colors.text,
    fontSize: typography.sizes.sm,
    cursor: 'pointer',
    fontFamily: typography.fontFamily,
  };

  return (
    <div data-testid="login-overlay" style={overlayStyle}>
      <section data-testid="login-section" style={cardStyle}>
        <div data-testid="login-logo" style={logoStyle}>
          {/* Alt text accesible; el logo es decorativo en el shell legacy. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/shimano-logo.png"
            alt="Shimano"
            style={{ display: 'block', height: 30, width: 'auto', maxWidth: 180 }}
          />
        </div>

        <h1
          style={{
            margin: 0,
            fontSize: typography.sizes.lg,
            fontWeight: typography.weights.bold,
            letterSpacing: typography.letterSpacing.tight,
            color: colors.text,
          }}
        >
          App Vendedores
        </h1>
        <p
          style={{
            margin: `${spacing.base} 0 ${spacing.lg}`,
            fontSize: typography.sizes.sm,
            color: colors.textSecondary,
            lineHeight: 1.5,
          }}
        >
          Iniciá sesión con tu email y contraseña. La primera vez te las pasa el
          administrador.
        </p>
        <p
          style={{
            fontSize: typography.sizes.xs,
            color: colors.textSecondary,
            margin: 0,
          }}
        >
          Volverás a: <code data-testid="login-next">{next}</code>
        </p>

        <form
          data-testid="login-form"
          onSubmit={handleSubmit}
          style={{ marginTop: spacing.xl, textAlign: 'left' }}
        >
          <label htmlFor="login-email" style={labelStyle}>
            Email
          </label>
          <input
            id="login-email"
            type="email"
            name="email"
            data-testid="login-email"
            required
            autoComplete="username"
            inputMode="email"
            placeholder="tu.email@ejemplo.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={submitting}
            style={inputStyle}
          />

          <label htmlFor="login-password" style={labelStyle}>
            Contraseña
          </label>
          <input
            id="login-password"
            type="password"
            name="password"
            data-testid="login-password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={submitting}
            style={inputStyle}
          />

          {error ? (
            <div
              role="alert"
              data-testid="login-error"
              style={{
                marginTop: spacing.lg,
                padding: `${spacing.base} ${spacing.lg}`,
                background: '#fde5e4',
                color: '#9b1a13',
                border: `1px solid ${colors.danger}`,
                borderRadius: radius.sm,
                fontSize: typography.sizes.sm,
                lineHeight: 1.4,
              }}
            >
              {error}
            </div>
          ) : null}

          <button
            type="submit"
            data-testid="login-submit"
            disabled={submitting}
            style={submitStyle}
          >
            {submitting ? 'Ingresando…' : 'Iniciar sesión'}
          </button>

          {devMode ? (
            <button
              type="button"
              data-testid="login-synth"
              onClick={prefillSynthetic}
              style={synthBtnStyle}
            >
              Usar cuenta sintética (solo dev)
            </button>
          ) : null}
        </form>

        {devMode ? (
          <p
            style={{
              color: colors.textSecondary,
              marginTop: spacing.xl,
              fontSize: typography.sizes.xs,
              lineHeight: 1.5,
            }}
          >
            Modo DEV con emulator. Credenciales sintéticas se crean con{' '}
            <code>pnpm staging:local:create-user</code>.
          </p>
        ) : null}

        <div
          style={{
            marginTop: spacing.xl,
            paddingTop: spacing.lg,
            borderTop: `1px solid ${colors.border}`,
            fontSize: typography.sizes.xs,
            color: colors.textSecondary,
          }}
        >
          <a
            href="/politica-privacidad.html"
            data-testid="login-privacy"
            style={{ color: colors.primary, textDecoration: 'none' }}
          >
            Política de privacidad
          </a>
        </div>
      </section>
    </div>
  );
}

function mapFirebaseError(message: string): string {
  if (message.includes('auth/invalid-credential')) return 'Credenciales inválidas';
  if (message.includes('auth/user-not-found')) return 'Usuario no encontrado';
  if (message.includes('auth/wrong-password')) return 'Contraseña incorrecta';
  if (message.includes('auth/invalid-email')) return 'Email inválido';
  if (message.includes('auth/too-many-requests'))
    return 'Demasiados intentos, probá más tarde';
  if (message.includes('auth/network-request-failed'))
    return 'Error de red al contactar Firebase Auth. ¿Está el emulator corriendo?';
  if (message.includes('session_cookie_failed'))
    return 'No se pudo setear la cookie de sesión';
  return 'Error de autenticación';
}
