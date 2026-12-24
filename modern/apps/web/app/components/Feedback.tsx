import type { ReactNode } from 'react';

/**
 * R17 Frente B — Componentes basicos de feedback.
 *
 * Son Server Components (sin hooks). Para interacciones dinamicas se usa
 * revalidatePath() en los Server Actions + search params para flash
 * messages entre navigaciones. NO introducimos lib UI nueva (R17 §6).
 */

export function Alert({
  variant = 'error',
  children,
}: {
  readonly variant?: 'success' | 'error' | 'warning' | 'info';
  readonly children: ReactNode;
}) {
  const palette = {
    error: { bg: '#fdecea', border: '#a00', fg: '#a00' },
    success: { bg: '#e7f6ec', border: '#1a7f37', fg: '#1a7f37' },
    warning: { bg: '#fff3cd', border: '#8a6d3b', fg: '#8a6d3b' },
    info: { bg: '#eef5fb', border: '#1f6feb', fg: '#1f6feb' },
  }[variant];
  return (
    <div
      role={variant === 'error' ? 'alert' : 'status'}
      style={{
        padding: '0.75rem 1rem',
        border: `1px solid ${palette.border}`,
        borderRadius: 4,
        background: palette.bg,
        color: palette.fg,
        marginBottom: '1rem',
      }}
    >
      {children}
    </div>
  );
}

export function Empty({ children }: { readonly children: ReactNode }) {
  return (
    <p
      role="status"
      style={{
        padding: '1.5rem',
        textAlign: 'center',
        color: '#666',
        border: '1px dashed #ccc',
        borderRadius: 4,
      }}
    >
      {children}
    </p>
  );
}

export function ErrorPanel({
  title,
  status,
  error,
  code,
  testId,
}: {
  readonly title: string;
  readonly status: number;
  readonly error: string;
  readonly code?: string;
  readonly testId?: string;
}) {
  return (
    <section style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}>
      <h1 data-testid={testId}>{title}</h1>
      <Alert variant="error">
        No se pudo cargar la informacion ({error}
        {status > 0 ? ` - HTTP ${status}` : ''}
        {code ? ` [${code}]` : ''}).
      </Alert>
      <p>
        Es probable que falte autenticacion. Logueate con una cuenta que tenga
        el rol requerido y volve a cargar.
      </p>
    </section>
  );
}
