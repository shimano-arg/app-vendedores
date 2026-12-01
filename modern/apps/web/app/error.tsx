'use client';

import { useEffect } from 'react';

/**
 * R17 Frente E — Error boundary global (Client Component).
 *
 * Next.js monta `error.tsx` cuando un Server Component o subarbol de UI
 * arroja. Debe ser client component ('use client') y exponer `reset`.
 *
 * NO imprimir trazas sensibles (CLAUDE.md privacidad): mostrar mensaje
 * generico + opcion de reintento. El detalle queda en logs server-side.
 */
export default function GlobalError({
  error,
  reset,
}: {
  readonly error: Error & { digest?: string };
  readonly reset: () => void;
}) {
  useEffect(() => {
    // Log fire-and-forget. En prod: enviar a observabilidad.
    // eslint-disable-next-line no-console
    console.error('[app error boundary]', error.digest ?? error.name);
  }, [error]);

  return (
    <section
      role="alert"
      style={{
        padding: '2rem',
        maxWidth: 720,
        margin: '2rem auto',
        border: '1px solid #c00',
        background: '#fee',
      }}
    >
      <h1 style={{ margin: 0, fontSize: '1.25rem' }}>Algo salio mal</h1>
      <p style={{ margin: '0.75rem 0' }}>
        No pudimos completar la operacion. Reintenta en unos segundos. Si el
        problema persiste, avisa al equipo con el codigo{' '}
        <code>{error.digest ?? 'sin-digest'}</code>.
      </p>
      <button
        type="button"
        onClick={reset}
        style={{
          padding: '0.5rem 1rem',
          minHeight: 44,
          minWidth: 120,
          background: '#111',
          color: '#fff',
          border: 0,
          cursor: 'pointer',
        }}
      >
        Reintentar
      </button>
    </section>
  );
}
