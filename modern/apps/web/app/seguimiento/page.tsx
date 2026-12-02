import Link from 'next/link';
import { VisitListResponseSchema, type Visit } from '@shimano/shared';
import {
  Badge,
  Card,
  MetricCard,
  colors,
  radius,
  spacing,
  typography,
} from '../../src/design-system';

type Search = Record<string, string | string[] | undefined>;

async function getVisits(
  search: Search,
): Promise<{ data: Visit[]; total: number; error: string | null }> {
  const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787';
  const params = new URLSearchParams();
  const vendedorId =
    typeof search.vendedorId === 'string' ? search.vendedorId : undefined;
  const interactionType =
    typeof search.interactionType === 'string'
      ? search.interactionType
      : undefined;
  if (vendedorId) params.set('vendedorId', vendedorId);
  if (interactionType) params.set('interactionType', interactionType);
  params.set('limit', '200');

  try {
    const res = await fetch(
      `${apiBase}/seguimiento/visits?${params.toString()}`,
      {
        cache: 'no-store',
      },
    );
    if (!res.ok) return { data: [], total: 0, error: `API ${res.status}` };
    const json = await res.json();
    const parsed = VisitListResponseSchema.safeParse(json);
    if (!parsed.success)
      return { data: [], total: 0, error: 'payload_invalido' };
    return {
      data: parsed.data.data,
      total: parsed.data.total,
      error: null,
    };
  } catch (err) {
    return {
      data: [],
      total: 0,
      error: err instanceof Error ? err.message : 'fetch_failed',
    };
  }
}

/**
 * R24 P5.D — Seguimiento comercial replicando legacy.
 *
 * Replica el pane legacy con:
 *   - MetricCards (visitas / contactos / GPS valido / sin GPS).
 *   - Cards tipo "agenda card" por visita, ordenadas por fecha
 *     descendente.
 *   - Badge diferenciando visita presencial de contacto telefonico.
 *   - Indicador de GPS capturado.
 */
export default async function SeguimientoPage({
  searchParams,
}: {
  readonly searchParams: Promise<Search>;
}) {
  const sp = await searchParams;
  const { data, total, error } = await getVisits(sp);
  const vendedorId = typeof sp.vendedorId === 'string' ? sp.vendedorId : '';
  const interactionType =
    typeof sp.interactionType === 'string' ? sp.interactionType : '';

  const visitas = data.filter((v) => v.interactionType === 'visita').length;
  const contactos = data.filter((v) => v.interactionType === 'contacto').length;
  const conGps = data.filter((v) => v.gps && v.gps.lat !== null).length;

  return (
    <section
      data-testid="seguimiento-page"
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
          Seguimiento comercial
        </h1>
        <p style={{ color: colors.textSecondary, margin: `${spacing.base} 0 0` }}>
          Visitas y contactos (equivalente a legacy /visits). Los contactos
          ra&#769;pidos (tele&#769;fono/WhatsApp) tienen interactionType=contacto.
        </p>
      </header>

      <div
        data-testid="seguimiento-metrics"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: spacing.xl,
          marginBottom: spacing['3xl'],
        }}
      >
        <MetricCard label="Total" value={total.toString()} />
        <MetricCard label="Visitas" value={visitas.toString()} />
        <MetricCard label="Contactos" value={contactos.toString()} />
        <MetricCard
          label="Con GPS"
          value={conGps.toString()}
          deltaVariant="positive"
        />
      </div>

      <form
        method="get"
        data-testid="seguimiento-filters"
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
          type="text"
          name="vendedorId"
          defaultValue={vendedorId}
          placeholder="Vendedor ID"
          aria-label="Filtrar por vendedor"
          data-testid="seguimiento-vendedor-input"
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
          name="interactionType"
          defaultValue={interactionType}
          aria-label="Tipo de interaccion"
          data-testid="seguimiento-type-filter"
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
          <option value="">(Todos)</option>
          <option value="visita">Visita</option>
          <option value="contacto">Contacto</option>
        </select>
        <button
          type="submit"
          data-testid="seguimiento-filter-btn"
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
        <p role="alert" style={{ color: colors.danger }}>
          Error cargando seguimientos: {error}
        </p>
      )}

      {!error && (
        <div
          data-testid="seguimiento-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
            gap: spacing.xl,
          }}
        >
          {data.map((v) => (
            <Card
              key={v.id}
              data-testid={`seguimiento-card-${v.id}`}
              headerExtra={
                <Badge
                  variant={v.interactionType === 'visita' ? 'info' : 'neutral'}
                >
                  {v.interactionType === 'visita' ? 'VISITA' : 'CONTACTO'}
                </Badge>
              }
              title={v.tienda}
              subtitle={`${v.fecha} · ${v.vendedorId}`}
            >
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: spacing.base,
                }}
              >
                {v.provincia || v.localidad ? (
                  <div
                    style={{
                      fontSize: typography.sizes.sm,
                      color: colors.textSecondary,
                    }}
                  >
                    {[v.localidad, v.provincia].filter(Boolean).join(' · ')}
                  </div>
                ) : null}
                {v.comentario ? (
                  <p
                    style={{
                      margin: 0,
                      fontSize: typography.sizes.base,
                      color: colors.text,
                    }}
                  >
                    {v.comentario}
                  </p>
                ) : null}
                <div
                  style={{
                    display: 'flex',
                    gap: spacing.base,
                    flexWrap: 'wrap',
                    marginTop: spacing.base,
                    fontSize: typography.sizes.sm,
                    color: colors.textSecondary,
                  }}
                >
                  {v.gps && v.gps.lat !== null && v.gps.lon !== null ? (
                    <Badge variant="success">GPS</Badge>
                  ) : (
                    <Badge variant="neutral">SIN GPS</Badge>
                  )}
                  {v.photos.length > 0 ? (
                    <Badge variant="info">
                      {v.photos.length} FOTO{v.photos.length === 1 ? '' : 'S'}
                    </Badge>
                  ) : null}
                </div>
                <div style={{ marginTop: spacing.base }}>
                  <Link
                    href={`/clientes/${encodeURIComponent(v.clienteId)}?tab=historial`}
                    style={{
                      color: colors.primary,
                      fontSize: typography.sizes.sm,
                      textDecoration: 'none',
                    }}
                  >
                    Ver cliente →
                  </Link>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      {data.length === 0 && !error && (
        <Card>
          <p style={{ color: colors.textSecondary, margin: 0 }}>
            No hay seguimientos para los filtros actuales.
          </p>
        </Card>
      )}
    </section>
  );
}
