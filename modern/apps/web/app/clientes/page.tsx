import Link from 'next/link';
import { ClienteListResponseSchema, type Cliente } from '@shimano/shared';

type Search = Record<string, string | string[] | undefined>;

async function getClientes(search: Search): Promise<{
  data: Cliente[];
  total: number;
  error: string | null;
}> {
  const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787';
  const params = new URLSearchParams();
  const q = typeof search.q === 'string' ? search.q : undefined;
  if (q) params.set('q', q);

  try {
    const res = await fetch(`${apiBase}/clientes?${params.toString()}`, {
      cache: 'no-store',
    });
    if (!res.ok) return { data: [], total: 0, error: `API ${res.status}` };
    const json = await res.json();
    const parsed = ClienteListResponseSchema.safeParse(json);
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

export default async function ClientesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Search>;
}) {
  const sp = await searchParams;
  const { data, total, error } = await getClientes(sp);
  const q = typeof sp.q === 'string' ? sp.q : '';

  return (
    <section style={{ padding: '2rem', maxWidth: 960, margin: '0 auto' }}>
      <h1>Clientes</h1>

      <form method="get" style={{ marginBottom: '1rem' }}>
        <input
          type="text"
          name="q"
          defaultValue={q}
          placeholder="Buscar razon social o cardCode..."
          aria-label="Buscar clientes"
          style={{ padding: '0.5rem', width: 320 }}
        />
        <button type="submit" style={{ marginLeft: 8, padding: '0.5rem 1rem' }}>
          Buscar
        </button>
      </form>

      {error && (
        <p role="alert" style={{ color: '#b00' }}>
          Error cargando clientes: {error}
        </p>
      )}

      {!error && (
        <>
          <p>
            Mostrando {data.length} de {total} clientes.
          </p>
          <ul>
            {data.map((c) => (
              <li key={c.id}>
                <Link href={`/clientes/${c.id}`}>
                  <strong>{c.razonSocial}</strong>
                </Link>
                {c.cardCode ? (
                  <>
                    {' '}
                    <code>({c.cardCode})</code>
                  </>
                ) : (
                  <> (pre-SAP)</>
                )}
                {' '}
                {c.provincia ? `- ${c.provincia}` : ''}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
