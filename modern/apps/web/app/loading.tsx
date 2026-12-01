/**
 * R17 Frente E — Loading global (suspense fallback).
 *
 * Server Component estatico. Next.js lo usa automaticamente mientras se
 * resuelve el Server Component hijo. Mantener minimal: nada de hooks,
 * nada de datos. Si quieres loading por ruta, crear `loading.tsx` dentro
 * de ese segmento.
 */
export default function Loading() {
  return (
    <section
      aria-busy="true"
      aria-live="polite"
      style={{ padding: '2rem', maxWidth: 960, margin: '0 auto', color: '#555' }}
    >
      <p>Cargando...</p>
    </section>
  );
}
