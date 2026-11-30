import Link from 'next/link';

/**
 * Landing placeholder.
 * El objetivo de la migracion es portar las 37k lineas de index.html
 * de /APP VENDEDORES a Server Components + Client Components Next.js.
 *
 * Los modulos low-risk se exponen via Navigation + paginas dedicadas:
 * - /productos  -> catalogo + consulta
 * - /clientes   -> clientes
 * - /vendedor   -> vendedores
 */
export default function HomePage() {
  const vendedoresDemo = [
    { id: 'vendedor-1', nombre: 'Vendedor 1 (demo)' },
    { id: 'vendedor-2', nombre: 'Vendedor 2 (demo)' },
    { id: 'vendedor-3', nombre: 'Vendedor 3 (demo)' },
  ];

  return (
    <section style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}>
      <h1>App Vendedores Shimano &mdash; scaffold local</h1>
      <p>
        Entorno: <strong>{process.env.NEXT_PUBLIC_APP_ENV ?? 'dev'}</strong>
      </p>
      <p>
        API base:{' '}
        <code>{process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787'}</code>
      </p>

      <h2>Modulos migrados (R8 Section 10)</h2>
      <ul>
        <li>
          <Link href="/productos">Catalogo</Link> &mdash; listado + busqueda + detalle por SKU.
        </li>
        <li>
          <Link href="/clientes">Clientes</Link> &mdash; listado + busqueda + detalle.
        </li>
        <li>
          <Link href="/vendedor">Vendedores</Link> &mdash; listado con filtros.
        </li>
      </ul>

      <h2>Vendedores (demo)</h2>
      <ul>
        {vendedoresDemo.map((v) => (
          <li key={v.id}>
            <Link href={`/vendedor/${v.id}`}>{v.nombre}</Link>
          </li>
        ))}
      </ul>

      <hr />
      <small>
        Scaffold no productivo. Resolucion Consolidada N 3 Section 4.1
        &mdash; vinculante hasta 2026-11-30.
      </small>
    </section>
  );
}
