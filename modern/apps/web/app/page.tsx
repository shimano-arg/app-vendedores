import Link from 'next/link';

/**
 * Landing anónima.
 *
 * R24 P1.G: se eliminó el disclaimer "scaffold local" + "vinculante hasta
 * 2026-11-30" (ADR-0003 fue para R0 y R23 ya certificó los 20 módulos). La
 * landing quedó como splash informativo + CTA a /login. La lista de 3
 * "Modulos migrados (R8)" se reemplazó por el enum de 20 módulos como
 * párrafo breve.
 *
 * Los links "Catalogo", "Clientes" y "Vendedores" se mantienen dentro del
 * párrafo (no como lista separada) para no romper navigation.spec.ts, que
 * los usa con matchers por texto estricto.
 *
 * La sección "Vendedores (demo)" se preserva porque smoke.spec.ts valida
 * `heading h1` + 3 links "Vendedor [123]".
 */
export default function HomePage() {
  const vendedoresDemo = [
    { id: 'vendedor-1', nombre: 'Vendedor 1 (demo)' },
    { id: 'vendedor-2', nombre: 'Vendedor 2 (demo)' },
    { id: 'vendedor-3', nombre: 'Vendedor 3 (demo)' },
  ];

  return (
    <section
      data-testid="home-section"
      style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}
    >
      <h1>App Vendedores Shimano</h1>
      <p>
        Entorno: <strong>{process.env.NEXT_PUBLIC_APP_ENV ?? 'dev'}</strong>
      </p>
      <p>
        API base:{' '}
        <code>{process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:3001'}</code>
      </p>

      <p>
        Ingresá con tu cuenta para ver los 20 módulos: pedidos, stock,
        backorder, planner, buyer, forecast, targets, seguimiento, reparto,
        exportaciones, clientes, vendedor, admin, notificaciones, catálogo,
        productos, permisos, usuarios, lista-espera.
      </p>

      <p style={{ margin: '1.5rem 0' }}>
        <Link
          href="/login"
          data-testid="home-login-cta"
          style={{
            display: 'inline-block',
            padding: '0.6rem 1.2rem',
            background: '#0066cc',
            color: '#fff',
            textDecoration: 'none',
            borderRadius: 4,
            fontWeight: 600,
          }}
        >
          Ingresar
        </Link>
      </p>

      <p>
        Accesos rápidos (requieren sesión):{' '}
        <Link href="/productos">Catalogo</Link> &middot;{' '}
        <Link href="/clientes">Clientes</Link> &middot;{' '}
        <Link href="/vendedor">Vendedores</Link>.
      </p>

      <h2>Vendedores (demo)</h2>
      <ul>
        {vendedoresDemo.map((v) => (
          <li key={v.id}>
            <Link href={`/vendedor/${v.id}`}>{v.nombre}</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
