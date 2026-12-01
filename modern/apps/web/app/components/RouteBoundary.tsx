'use client';

import { useEffect } from 'react';

/**
 * R17 Frente E — Boundary reutilizable por ruta.
 *
 * Cada segmento Next.js puede importar este componente desde su `error.tsx`
 * para evitar duplicar el mismo UI. Mantiene `reset` wiring sin fugar
 * detalles sensibles.
 */
export interface RouteErrorProps {
  readonly error: Error & { digest?: string };
  readonly reset: () => void;
  readonly module?: string;
}

export function RouteError({ error, reset, module }: RouteErrorProps) {
  useEffect(() => {
    // eslint-disable-next-line no-console
    console.error(`[error:${module ?? 'route'}]`, error.digest ?? error.name);
  }, [error, module]);

  return (
    <section
      role="alert"
      style={{
        padding: '1.5rem',
        maxWidth: 720,
        margin: '1.5rem auto',
        border: '1px solid #c00',
        background: '#fee',
      }}
    >
      <h2 style={{ margin: 0, fontSize: '1.1rem' }}>
        {module ? `Error en ${module}` : 'Error'}
      </h2>
      <p style={{ margin: '0.5rem 0' }}>
        No pudimos cargar esta vista. Reintenta. Codigo{' '}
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

export function RouteLoading({ label }: { readonly label?: string }) {
  return (
    <section
      aria-busy="true"
      aria-live="polite"
      style={{ padding: '1.5rem', color: '#555' }}
    >
      <p>{label ?? 'Cargando...'}</p>
    </section>
  );
}
