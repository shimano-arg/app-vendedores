import { VisitListResponseSchema, type Visit } from '@shimano/shared';

/**
 * R15 §9 Bloque C — Modulo 6 Seguimiento comercial.
 *
 * Server Component list-only (lista de visitas + link a new).
 * Scope reducido:
 *   - Lista las visitas (filtros via querystring: vendedorId, interactionType).
 *   - Formulario basico de creacion POST /seguimiento/visits.
 *     NOTA: el POST corre server-side via `use server` para mantener auth
 *     en el handler legitimo. Como el scaffold no tiene cookies/session,
 *     el form apunta a la API externa pero NO manda token (devuelve 401).
 *     El objetivo del scaffold es validar shape + UI contract, NO auth
 *     client-side (bloqueado por ADR R10 §9).
 */

type Search = Record<string, string | string[] | undefined>;

async function getVisits(
  search: Search,
): Promise<{ data: Visit[]; total: number; error: string | null }> {
  const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787';
  const params = new URLSearchParams();
  const vendedorId = typeof search.vendedorId === 'string' ? search.vendedorId : undefined;
  const interactionType = typeof search.interactionType === 'string' ? search.interactionType : undefined;
  if (vendedorId) params.set('vendedorId', vendedorId);
  if (interactionType) params.set('interactionType', interactionType);

  try {
    const res = await fetch(`${apiBase}/seguimiento/visits?${params.toString()}`, {
      cache: 'no-store',
    });
    if (!res.ok) return { data: [], total: 0, error: `API ${res.status}` };
    const json = await res.json();
    const parsed = VisitListResponseSchema.safeParse(json);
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

export default async function SeguimientoPage({
  searchParams,
}: {
  readonly searchParams: Promise<Search>;
}) {
  const sp = await searchParams;
  const { data, total, error } = await getVisits(sp);
  const vendedorId = typeof sp.vendedorId === 'string' ? sp.vendedorId : '';
  const interactionType = typeof sp.interactionType === 'string' ? sp.interactionType : '';

  return (
    <section style={{ padding: '2rem', maxWidth: 960, margin: '0 auto' }}>
      <h1>Seguimiento comercial</h1>
      <p style={{ color: '#666' }}>
        Visitas y contactos (equivalente a legacy /visits). Los contactos
        rapidos (telefono/WhatsApp) tienen interactionType=contacto.
      </p>

      <form method="get" style={{ marginBottom: '1rem', display: 'flex', gap: 8 }}>
        <input
          type="text"
          name="vendedorId"
          defaultValue={vendedorId}
          placeholder="Vendedor ID (ej. vendedor-1)"
          aria-label="Filtrar por vendedor"
          style={{ padding: '0.5rem', width: 240 }}
        />
        <select
          name="interactionType"
          defaultValue={interactionType}
          aria-label="Tipo de interaccion"
          style={{ padding: '0.5rem' }}
        >
          <option value="">(Todos)</option>
          <option value="visita">Visita</option>
          <option value="contacto">Contacto</option>
        </select>
        <button type="submit" style={{ padding: '0.5rem 1rem' }}>
          Filtrar
        </button>
      </form>

      {error && (
        <p role="alert" style={{ color: '#b00' }}>
          Error cargando seguimientos: {error}
        </p>
      )}

      {!error && (
        <>
          <p>
            Mostrando {data.length} de {total} registros.
          </p>
          <ul>
            {data.map((v) => (
              <li key={v.id}>
                <strong>{v.tienda}</strong> ({v.interactionType}){' '}
                <span style={{ color: '#666' }}>
                  — {v.fecha} — {v.vendedorId}
                </span>
                {v.comentario ? (
                  <div style={{ fontSize: 13, color: '#555', marginLeft: 16 }}>
                    {v.comentario}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}

      <h2 style={{ marginTop: '2rem' }}>Nuevo seguimiento (demo)</h2>
      <p style={{ fontSize: 13, color: '#888' }}>
        Formulario demostrativo. En produccion este form requerira token
        de auth (ADR R10 §9); aqui queda como contrato de UI.
      </p>
      <form
        method="post"
        action={`${process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787'}/seguimiento/visits`}
        style={{ display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 480 }}
      >
        <input type="text" name="clienteId" placeholder="Cliente ID" required />
        <input type="text" name="vendedorId" placeholder="Vendedor ID" required />
        <select name="interactionType" required>
          <option value="visita">Visita</option>
          <option value="contacto">Contacto</option>
        </select>
        <input type="date" name="fecha" required />
        <input type="text" name="tienda" placeholder="Tienda" required />
        <textarea name="comentario" placeholder="Comentario (opcional)" rows={3} />
        <button type="submit">Crear (demo, sin auth)</button>
      </form>
    </section>
  );
}
