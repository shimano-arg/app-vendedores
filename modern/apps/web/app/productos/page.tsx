import Link from 'next/link';
import {
  ProductoListResponseSchema,
  type ProductoListResponse,
} from '@shimano/shared';
import {
  Badge,
  Card,
  colors,
  radius,
  spacing,
  typography,
} from '../../src/design-system';

type Search = Record<string, string | string[] | undefined>;

async function getProductos(search: Search): Promise<{
  data: ProductoListResponse | null;
  error: string | null;
}> {
  const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787';
  const params = new URLSearchParams();
  const q = typeof search.q === 'string' ? search.q : undefined;
  const marca = typeof search.marca === 'string' ? search.marca : undefined;
  const familia =
    typeof search.familia === 'string' ? search.familia : undefined;
  if (q) params.set('q', q);
  if (marca) params.set('marca', marca);
  if (familia) params.set('familia', familia);
  params.set('limit', '200');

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

const MARCAS = ['SHIMANO', 'PESCA', 'BIKE', 'OTROS'] as const;

/**
 * R24 P5.D — Catalogo de productos replicando legacy pane productos.
 *
 * Replica el pane legacy con:
 *   - Filtros por marca + familia + busqueda libre (server-side).
 *   - Toggle grid/lista (via querystring view=grid|lista).
 *   - Cards con precio prominente + badge por marca.
 */
export default async function ProductosPage({
  searchParams,
}: {
  readonly searchParams: Promise<Search>;
}) {
  const sp = await searchParams;
  const { data, error } = await getProductos(sp);
  const q = typeof sp.q === 'string' ? sp.q : '';
  const marca = typeof sp.marca === 'string' ? sp.marca : '';
  const familia = typeof sp.familia === 'string' ? sp.familia : '';
  const view: 'grid' | 'lista' = sp.view === 'lista' ? 'lista' : 'grid';

  const familias = data
    ? Array.from(
        new Set(
          data.data.map((p) => p.familia).filter((v): v is string => v !== null),
        ),
      ).sort()
    : [];

  const fmtPrecio = (n: number, moneda: string) =>
    `${moneda === 'USD' ? 'US$' : '$'} ${n.toLocaleString('es-AR', {
      maximumFractionDigits: 0,
    })}`;

  return (
    <section
      data-testid="productos-page"
      style={{
        padding: spacing['3xl'],
        maxWidth: 1200,
        margin: '0 auto',
        fontFamily: typography.fontFamily,
      }}
    >
      <header
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: spacing.lg,
          marginBottom: spacing['3xl'],
        }}
      >
        <div>
          <h1
            style={{
              fontSize: typography.sizes.xl,
              letterSpacing: typography.letterSpacing.tight,
              margin: 0,
            }}
          >
            Catalogo
          </h1>
          {data && (
            <p
              style={{
                color: colors.textSecondary,
                margin: `${spacing.base} 0 0`,
              }}
            >
              {data.data.length} de {data.total} productos
            </p>
          )}
        </div>
        <div
          data-testid="productos-view-toggle"
          style={{
            display: 'inline-flex',
            background: colors.bgSecondary,
            borderRadius: radius.sm,
            padding: 2,
            border: `1px solid ${colors.border}`,
          }}
        >
          {(['grid', 'lista'] as const).map((v) => {
            const activeView = view === v;
            const params = new URLSearchParams();
            if (q) params.set('q', q);
            if (marca) params.set('marca', marca);
            if (familia) params.set('familia', familia);
            params.set('view', v);
            return (
              <Link
                key={v}
                href={`/productos?${params.toString()}`}
                data-testid={`productos-view-${v}`}
                style={{
                  padding: '6px 14px',
                  borderRadius: 6,
                  fontSize: typography.sizes.sm,
                  color: activeView ? colors.text : colors.textSecondary,
                  background: activeView ? colors.card : 'transparent',
                  boxShadow: activeView ? '0 1px 2px rgba(0,0,0,0.08)' : 'none',
                  textDecoration: 'none',
                  fontWeight: typography.weights.semibold,
                }}
              >
                {v === 'grid' ? 'Grid' : 'Lista'}
              </Link>
            );
          })}
        </div>
      </header>

      <form
        method="get"
        data-testid="productos-filters"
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
          placeholder="SKU o nombre..."
          aria-label="Buscar productos"
          data-testid="productos-search-input"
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
          name="marca"
          defaultValue={marca}
          aria-label="Filtrar por marca"
          data-testid="productos-marca-filter"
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
          <option value="">(Todas las marcas)</option>
          {MARCAS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <select
          name="familia"
          defaultValue={familia}
          aria-label="Filtrar por familia"
          data-testid="productos-familia-filter"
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
          <option value="">(Todas las familias)</option>
          {familias.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
        <input type="hidden" name="view" value={view} />
        <button
          type="submit"
          data-testid="productos-search-btn"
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
        <p role="alert" data-testid="productos-error" style={{ color: colors.danger }}>
          Error cargando catalogo: {error}
        </p>
      )}

      {data && view === 'grid' && (
        <div
          data-testid="productos-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
            gap: spacing.xl,
          }}
        >
          {data.data.map((p) => (
            <Link
              key={p.sku}
              href={`/productos/${p.sku}`}
              data-testid={`producto-card-${p.sku}`}
              style={{ textDecoration: 'none', color: 'inherit' }}
            >
              <Card>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: spacing.base,
                  }}
                >
                  <div
                    style={{
                      fontSize: typography.sizes.sm,
                      fontFamily: 'ui-monospace, Menlo, monospace',
                      color: colors.textSecondary,
                    }}
                  >
                    {p.sku}
                  </div>
                  <strong
                    style={{
                      fontSize: typography.sizes.md,
                      color: colors.text,
                      letterSpacing: typography.letterSpacing.tight,
                    }}
                  >
                    {p.nombre}
                  </strong>
                  <div
                    style={{
                      display: 'flex',
                      gap: spacing.base,
                      flexWrap: 'wrap',
                    }}
                  >
                    {p.marca ? (
                      <Badge
                        variant={p.marca === 'BIKE' ? 'success' : 'info'}
                      >
                        {p.marca}
                      </Badge>
                    ) : null}
                    {p.familia ? (
                      <Badge variant="neutral">{p.familia}</Badge>
                    ) : null}
                  </div>
                  <div
                    style={{
                      marginTop: spacing.base,
                      fontSize: typography.sizes.lg,
                      fontWeight: typography.weights.bold,
                      color: colors.text,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {fmtPrecio(p.precioLista, p.moneda)}
                  </div>
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}

      {data && view === 'lista' && (
        <Card padded={false}>
          <table
            data-testid="productos-table"
            style={{
              width: '100%',
              borderCollapse: 'collapse',
              fontFamily: typography.fontFamily,
            }}
          >
            <thead>
              <tr style={{ background: colors.bgSecondary }}>
                <th style={th}>SKU</th>
                <th style={th}>Nombre</th>
                <th style={th}>Marca</th>
                <th style={{ ...th, textAlign: 'right' }}>Precio</th>
              </tr>
            </thead>
            <tbody>
              {data.data.map((p) => (
                <tr
                  key={p.sku}
                  style={{ borderBottom: `1px solid ${colors.border}` }}
                >
                  <td style={td}>
                    <Link
                      href={`/productos/${p.sku}`}
                      style={{ color: colors.primary, fontFamily: 'ui-monospace, Menlo, monospace' }}
                    >
                      {p.sku}
                    </Link>
                  </td>
                  <td style={td}>{p.nombre}</td>
                  <td style={td}>{p.marca ?? '—'}</td>
                  <td
                    style={{
                      ...td,
                      textAlign: 'right',
                      fontVariantNumeric: 'tabular-nums',
                      fontWeight: typography.weights.semibold,
                    }}
                  >
                    {fmtPrecio(p.precioLista, p.moneda)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </section>
  );
}

const th = {
  textAlign: 'left' as const,
  padding: `${spacing.lg} ${spacing.xl}`,
  borderBottom: `1px solid ${colors.border}`,
  color: colors.textSecondary,
  fontSize: typography.sizes.sm,
  fontWeight: typography.weights.semibold,
  textTransform: 'uppercase' as const,
  letterSpacing: typography.letterSpacing.wide,
};

const td = {
  padding: `${spacing.lg} ${spacing.xl}`,
  color: colors.text,
  fontSize: typography.sizes.base,
};
