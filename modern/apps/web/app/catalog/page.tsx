import Link from 'next/link';
import {
  ProductoListResponseSchema,
  type ProductoListResponse,
} from '@shimano/shared';
import { fetchApi } from '../../lib/api-client';

/**
 * /catalog -- primer modulo migrado (R10 Section 9 migracion progresiva).
 *
 * Diferencias vs /productos (legacy sin auth):
 *   - Llama al endpoint /catalog (autenticado) via fetchApi.
 *   - Lee el token de la cookie `shim_dev_token` (solo scaffold).
 *     En prod se reemplaza por `cookies()` de next/headers leyendo el cookie
 *     HttpOnly de sesion que setea /api/session con el ID token Firebase.
 *   - Si no hay token o token invalido, muestra pantalla de "requiere login"
 *     en vez de render parcial con datos de fixture leakeados.
 *
 * NO ejecuta login real: el scaffold documenta el camino pero no instala
 * firebase-admin (R10 Section 9: zero cloud deps + no secretos).
 */

type Search = Record<string, string | string[] | undefined>;

export const dynamic = 'force-dynamic';

async function getToken(): Promise<string | null> {
  // next/headers.cookies() es dynamic, invocado dentro del RSC.
  // Lo importamos aqui dentro para no romper build estatico de otras pages.
  const { cookies } = await import('next/headers');
  const store = await cookies();
  // scaffold: cookie de test. En prod: nombre sesion HttpOnly Secure.
  return store.get('shim_dev_token')?.value ?? null;
}

async function getCatalog(search: Search): Promise<{
  data: ProductoListResponse | null;
  error: { status: number; message: string } | null;
}> {
  const params = new URLSearchParams();
  const q = typeof search.q === 'string' ? search.q : undefined;
  const marca = typeof search.marca === 'string' ? search.marca : undefined;
  if (q) params.set('q', q);
  if (marca) params.set('marca', marca);

  const token = await getToken();
  const res = await fetchApi<unknown>(`/catalog?${params.toString()}`, { token });

  if (!res.ok) {
    return {
      data: null,
      error: {
        status: res.error.status,
        message: res.error.code ?? res.error.error,
      },
    };
  }

  const parsed = ProductoListResponseSchema.safeParse(res.data);
  if (!parsed.success) {
    return { data: null, error: { status: 0, message: 'payload_invalido' } };
  }
  return { data: parsed.data, error: null };
}

export default async function CatalogPage({
  searchParams,
}: {
  readonly searchParams: Promise<Search>;
}) {
  const sp = await searchParams;
  const { data, error } = await getCatalog(sp);
  const q = typeof sp.q === 'string' ? sp.q : '';

  return (
    <section style={{ padding: '2rem', maxWidth: 960, margin: '0 auto' }}>
      <h1>Catalogo (modulo migrado)</h1>
      <p style={{ color: '#666', fontSize: 14 }}>
        Primer modulo migrado a Next.js + Hono con auth real (R10 §9).
      </p>

      {error && error.status === 401 && (
        <div
          role="alert"
          style={{
            border: '1px solid #cc0',
            background: '#ffe',
            padding: '1rem',
            margin: '1rem 0',
          }}
        >
          <strong>Requiere login.</strong>
          <p style={{ margin: 0 }}>
            Esta ruta usa auth Firebase (R10 §9). En el scaffold local, setear la
            cookie <code>shim_dev_token</code> con un JWT HS256 valido antes de
            cargar la pagina. Ejemplo de generacion en el reporte.
          </p>
        </div>
      )}

      {error && error.status === 403 && (
        <div role="alert" style={{ border: '1px solid #c00', background: '#fee', padding: '1rem' }}>
          <strong>Sin permiso.</strong> El rol de tu usuario no accede a este recurso.
        </div>
      )}

      {error && error.status === 0 && (
        <div role="alert" style={{ border: '1px solid #c60', background: '#fed', padding: '1rem' }}>
          Error de red: {error.message}. La API Hono tiene que estar corriendo en
          localhost:8787.
        </div>
      )}

      {data && (
        <>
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

          <p>
            Mostrando {data.data.length} de {data.total} resultados.
          </p>

          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={th}>SKU</th>
                <th style={th}>Nombre</th>
                <th style={th}>Marca</th>
                <th style={{ ...th, textAlign: 'right' }}>Precio</th>
              </tr>
            </thead>
            <tbody>
              {data.data.map((p) => (
                <tr key={p.sku}>
                  <td style={td}>
                    <Link href={`/catalog/${p.sku}`}>
                      <code>{p.sku}</code>
                    </Link>
                  </td>
                  <td style={td}>{p.nombre}</td>
                  <td style={td}>{p.marca ?? '(sin marca)'}</td>
                  <td style={{ ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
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

const th: React.CSSProperties = {
  textAlign: 'left',
  padding: '0.5rem',
  borderBottom: '1px solid #ccc',
};
const td: React.CSSProperties = {
  padding: '0.5rem',
  borderBottom: '1px solid #eee',
};
