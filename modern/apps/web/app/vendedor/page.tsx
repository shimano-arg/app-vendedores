import Link from 'next/link';
import { VendedorListResponseSchema, type Vendedor } from '@shimano/shared';

type Search = Record<string, string | string[] | undefined>;

async function getVendedores(search: Search): Promise<{
  data: Vendedor[];
  total: number;
  error: string | null;
}> {
  const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787';
  const params = new URLSearchParams();
  const activo = typeof search.activo === 'string' ? search.activo : undefined;
  if (activo === 'true' || activo === 'false') params.set('activo', activo);

  try {
    const res = await fetch(`${apiBase}/vendedor?${params.toString()}`, {
      cache: 'no-store',
    });
    if (!res.ok) return { data: [], total: 0, error: `API ${res.status}` };
    const json = await res.json();
    const parsed = VendedorListResponseSchema.safeParse(json);
    if (!parsed.success) return { data: [], total: 0, error: 'payload_invalido' };
    return { data: parsed.data.data, total: parsed.data.total, error: null };
  } catch (err) {
    return {
      data: [],
      total: 0,
      error: err instanceof Error ? err.message : 'fetch_failed',
    };
  }
}

export default async function VendedoresPage({
  searchParams,
}: {
  readonly searchParams: Promise<Search>;
}) {
  const sp = await searchParams;
  const { data, total, error } = await getVendedores(sp);

  return (
    <section style={{ padding: '2rem', maxWidth: 960, margin: '0 auto' }}>
      <h1>Vendedores</h1>

      <nav aria-label="Filtros" style={{ marginBottom: '1rem' }}>
        <Link href="/vendedor">Todos</Link>
        {' | '}
        <Link href="/vendedor?activo=true">Activos</Link>
        {' | '}
        <Link href="/vendedor?activo=false">Inactivos</Link>
      </nav>

      {error && (
        <p role="alert" style={{ color: '#b00' }}>
          Error: {error}
        </p>
      )}

      {!error && (
        <>
          <p>Total: {total}</p>
          <ul>
            {data.map((v) => (
              <li key={v.id}>
                <Link href={`/vendedor/${v.id}`}>
                  <strong>{v.nombre}</strong>
                </Link>
                {' '}
                {v.zona ? `- ${v.zona}` : '(sin zona)'}
                {' '}
                {v.activo ? '' : <em>[inactivo]</em>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
