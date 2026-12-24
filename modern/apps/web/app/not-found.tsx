import Link from 'next/link';

/**
 * R17 Frente E — Not Found global (404).
 *
 * Next.js monta este componente cuando se invoca `notFound()` en un Server
 * Component o cuando no hay ruta coincidente. Server Component minimal.
 */
export default function NotFound() {
  return (
    <section
      style={{ padding: '2rem', maxWidth: 720, margin: '2rem auto', textAlign: 'center' }}
    >
      <h1 style={{ fontSize: '1.5rem', margin: 0 }}>Pagina no encontrada</h1>
      <p style={{ color: '#666', margin: '0.75rem 0' }}>
        La direccion solicitada no existe en App Vendedores.
      </p>
      <Link
        href="/"
        style={{
          display: 'inline-block',
          padding: '0.5rem 1rem',
          minHeight: 44,
          minWidth: 120,
          background: '#111',
          color: '#fff',
          textDecoration: 'none',
          borderRadius: 4,
        }}
      >
        Volver al inicio
      </Link>
    </section>
  );
}
