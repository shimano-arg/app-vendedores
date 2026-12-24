import Link from 'next/link';
import { ClienteListResponseSchema, type Cliente } from '@shimano/shared';
import {
  Card,
  colors,
  radius,
  spacing,
  typography,
} from '../../src/design-system';

type Search = Record<string, string | string[] | undefined>;

async function getClientes(search: Search): Promise<{
  data: Cliente[];
  total: number;
  error: string | null;
}> {
  const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787';
  const params = new URLSearchParams();
  const q = typeof search.q === 'string' ? search.q : undefined;
  const vendedorId =
    typeof search.vendedorId === 'string' ? search.vendedorId : undefined;
  if (q) params.set('q', q);
  if (vendedorId) params.set('vendedorId', vendedorId);
  params.set('limit', '200');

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

/**
 * R24 P5.D — /clientes replicado del pane legacy con apple-design.
 *
 * Reemplaza la UI inline por componentes del design system P5.B:
 * Card con subtitle + grid responsive de cards cliente. Mantiene form
 * de busqueda server-side (GET con querystring).
 */
export default async function ClientesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Search>;
}) {
  const sp = await searchParams;
  const { data, total, error } = await getClientes(sp);
  const q = typeof sp.q === 'string' ? sp.q : '';
  const vendedorFilter =
    typeof sp.vendedorId === 'string' ? sp.vendedorId : '';
  const provinciaFilter =
    typeof sp.provincia === 'string' ? sp.provincia : '';

  const vendedores = Array.from(
    new Set(
      data.map((c) => c.vendedorId).filter((v): v is string => v !== null),
    ),
  ).sort();
  const provincias = Array.from(
    new Set(
      data.map((c) => c.provincia).filter((v): v is string => v !== null),
    ),
  ).sort();

  const filtered = data.filter((c) => {
    if (provinciaFilter && c.provincia !== provinciaFilter) return false;
    return true;
  });

  return (
    <section
      data-testid="clientes-page"
      style={{
        padding: spacing['3xl'],
        maxWidth: 1200,
        margin: '0 auto',
        fontFamily: typography.fontFamily,
      }}
    >
      <header style={{ marginBottom: spacing['3xl'] }}>
        <h1
          style={{
            fontSize: typography.sizes.xl,
            letterSpacing: typography.letterSpacing.tight,
            margin: 0,
          }}
        >
          Clientes
        </h1>
        <p style={{ color: colors.textSecondary, margin: `${spacing.base} 0 0` }}>
          {filtered.length} de {total} clientes
        </p>
      </header>

      <form
        method="get"
        data-testid="clientes-filters"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: spacing.lg,
          marginBottom: spacing['3xl'],
          padding: spacing['2xl'],
          background: colors.card,
          border: `1px solid ${colors.border}`,
          borderRadius: radius.lg,
        }}
      >
        <input
          type="search"
          name="q"
          defaultValue={q}
          placeholder="Razon social, CUIT o CardCode..."
          aria-label="Buscar clientes"
          data-testid="clientes-search-input"
          style={{
            padding: '9px 12px',
            borderRadius: radius.sm,
            border: `1px solid ${colors.borderLight}`,
            fontSize: typography.sizes.base,
            fontFamily: typography.fontFamily,
            minHeight: 44,
          }}
        />
        <select
          name="provincia"
          defaultValue={provinciaFilter}
          aria-label="Filtrar por provincia"
          data-testid="clientes-provincia-filter"
          style={{
            padding: '9px 12px',
            borderRadius: radius.sm,
            border: `1px solid ${colors.borderLight}`,
            fontSize: typography.sizes.base,
            fontFamily: typography.fontFamily,
            minHeight: 44,
            background: colors.card,
          }}
        >
          <option value="">(Todas las provincias)</option>
          {provincias.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <select
          name="vendedorId"
          defaultValue={vendedorFilter}
          aria-label="Filtrar por vendedor"
          data-testid="clientes-vendedor-filter"
          style={{
            padding: '9px 12px',
            borderRadius: radius.sm,
            border: `1px solid ${colors.borderLight}`,
            fontSize: typography.sizes.base,
            fontFamily: typography.fontFamily,
            minHeight: 44,
            background: colors.card,
          }}
        >
          <option value="">(Todos los vendedores)</option>
          {vendedores.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
        <button
          type="submit"
          data-testid="clientes-search-btn"
          style={{
            padding: '9px 20px',
            borderRadius: radius.sm,
            border: 0,
            background: colors.primary,
            color: '#fff',
            fontSize: typography.sizes.base,
            fontWeight: typography.weights.semibold,
            cursor: 'pointer',
            minHeight: 44,
          }}
        >
          Filtrar
        </button>
      </form>

      {error && (
        <p role="alert" data-testid="clientes-error" style={{ color: colors.danger }}>
          Error cargando clientes: {error}
        </p>
      )}

      {!error && (
        <div
          data-testid="clientes-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
            gap: spacing.xl,
          }}
        >
          {filtered.map((c) => (
            <Link
              key={c.id}
              href={`/clientes/${c.id}`}
              data-testid={`cliente-card-${c.id}`}
              style={{ textDecoration: 'none', color: 'inherit' }}
            >
              <Card
                style={{
                  cursor: 'pointer',
                  transition: 'transform 180ms ease, box-shadow 180ms ease',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: spacing.base,
                  }}
                >
                  <strong
                    style={{
                      fontSize: typography.sizes.md,
                      color: colors.text,
                      letterSpacing: typography.letterSpacing.tight,
                    }}
                  >
                    {c.razonSocial}
                  </strong>
                  <div
                    style={{
                      fontSize: typography.sizes.sm,
                      color: colors.textSecondary,
                      fontFamily: 'ui-monospace, Menlo, monospace',
                    }}
                  >
                    {c.cardCode ?? '(pre-SAP)'}
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      gap: spacing.base,
                      flexWrap: 'wrap',
                      marginTop: spacing.base,
                    }}
                  >
                    {c.provincia ? (
                      <span
                        style={{
                          fontSize: typography.sizes.sm,
                          padding: '2px 8px',
                          borderRadius: radius.pill,
                          background: colors.bgSecondary,
                          color: colors.textSecondary,
                        }}
                      >
                        {c.provincia}
                      </span>
                    ) : null}
                    {c.vendedorId ? (
                      <span
                        style={{
                          fontSize: typography.sizes.sm,
                          padding: '2px 8px',
                          borderRadius: radius.pill,
                          background: '#e8f3fc',
                          color: '#2378b2',
                        }}
                      >
                        {c.vendedorId}
                      </span>
                    ) : null}
                  </div>
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
