import Link from 'next/link';
import {
  ProductoListResponseSchema,
  type ProductoListResponse,
} from '@shimano/shared';

/**
 * Catalogo: Server Component que fetchea el listado desde la API Hono.
 * Soporta ?q=... para consulta de productos (search server-side via querystring).
 * Degrada graceful si la API no responde (return lista vacia con error visible).
 *
 * Fallback: en dev se puede importar FIXTURE_PRODUCTOS del shared para
 * render offline, pero preferimos mostrar el estado real de la API para
 * detectar regresiones de contrato.
 */

type Search = Record<string, string | string[] | undefined>;

async function getProductos(search: Search): Promise<{
  data: ProductoListResponse | null;
  error: string | null;
}> {
  const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787';
  const params = new URLSearchParams();
  const q = typeof search.q === 'string' ? search.q : undefined;
  const marca = typeof search.marca === 'string' ? search.marca : undefined;
  if (q) params.set('q', q);
  if (marca) params.set('marca', marca);

  try {
    const res = await fetch(`${apiBase}/productos?${params.toString()}`, {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return { data: null, error: `API respondio ${res.status}` };
    }
    const json = await res.json();
    const parsed = ProductoListResponseSchema.safeParse(json);
    if (!parsed.success) {
      return { data: null, error: 'Payload invalido' };
    }
    return { data: parsed.data, error: null };
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'fetch_failed' };
  }
}

export default async function ProductosPage({
  searchParams,
}: {
  readonly searchParams: Promise<Search>;
}) {
  const sp = await searchParams;
  const { data, error } = await getProductos(sp);
  const q = typeof sp.q === 'string' ? sp.q : '';

  return (
    <section style={{ padding: '2rem', maxWidth: 960, margin: '0 auto' }}>
      <h1>Catalogo</h1>

      <form method="get" style={{ marginBottom: '1rem' }}>
        <input
          type="text"
          name="q"
          defaultValue={q}
          placeholder="Buscar SKU o nombre..."
          aria-label="Buscar productos"
          style={{ padding: '0.5rem', width: 320 }}
        />
        <button type="submit" style={{ marginLeft: 8, padding: '0.5rem 1rem' }}>
          Buscar
        </button>
      </form>

      {error && (
        <p role="alert" style={{ color: '#b00' }}>
          Error cargando catalogo: {error}
        </p>
      )}

      {data && (
        <>
          <p>
            Mostrando {data.data.length} de {data.total} resultados.
          </p>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left', padding: '0.5rem', borderBottom: '1px solid #ccc' }}>
                  SKU
                </th>
                <th style={{ textAlign: 'left', padding: '0.5rem', borderBottom: '1px solid #ccc' }}>
                  Nombre
                </th>
                <th style={{ textAlign: 'left', padding: '0.5rem', borderBottom: '1px solid #ccc' }}>
                  Marca
                </th>
                <th style={{ textAlign: 'right', padding: '0.5rem', borderBottom: '1px solid #ccc' }}>
                  Precio
                </th>
              </tr>
            </thead>
            <tbody>
              {data.data.map((p) => (
                <tr key={p.sku}>
                  <td style={{ padding: '0.5rem', borderBottom: '1px solid #eee' }}>
                    <Link href={`/productos/${p.sku}`}>
                      <code>{p.sku}</code>
                    </Link>
                  </td>
                  <td style={{ padding: '0.5rem', borderBottom: '1px solid #eee' }}>{p.nombre}</td>
                  <td style={{ padding: '0.5rem', borderBottom: '1px solid #eee' }}>
                    {p.marca ?? '(sin marca)'}
                  </td>
                  <td
                    style={{
                      padding: '0.5rem',
                      borderBottom: '1px solid #eee',
                      textAlign: 'right',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {p.moneda} {p.precioLista.toLocaleString('es-AR')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
