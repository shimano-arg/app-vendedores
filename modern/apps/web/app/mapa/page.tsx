import { ClienteListResponseSchema, type Cliente } from '@shimano/shared';
import {
  Card,
  colors,
  radius,
  spacing,
  typography,
} from '../../src/design-system';
import { MapView, type ClienteWithGeo } from './MapView';
import { MapaLegend } from './MapaLegend';

type Search = Record<string, string | string[] | undefined>;

async function getClientes(): Promise<{
  data: Cliente[];
  total: number;
  error: string | null;
}> {
  const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787';
  try {
    const res = await fetch(`${apiBase}/clientes?limit=500`, {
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
 * R24 P5.D — Pane /mapa (Mapa Argentina con Leaflet).
 *
 * Server Component que fetchea clientes del API y los pasa al componente
 * cliente <MapView>. Los filtros se aplican server-side al request
 * (vendedorId + provincia) y el componente cliente aplica el filtro final
 * para que el toggle visual sea instantaneo sin reload.
 *
 * Replica el pane legacy mapa.argentina con:
 *   - deptLayer + provLayer desde /geo.json (copia del root).
 *   - MarkerCluster para clientes con lat/lng.
 *   - Filtros por vendedor + provincia (dropdowns server + client sync).
 *   - Leyenda de colores vs vendedores.
 *
 * Nota: los lat/lng del seed modern son sinteticos (P6 report). Si la API
 * no expone `lat`/`lng` todavia, el mapa igual renderiza las layers de
 * provincia + departamento (lo mas pesado) y listo esta.
 */
export default async function MapaPage({
  searchParams,
}: {
  readonly searchParams: Promise<Search>;
}) {
  const sp = await searchParams;
  const { data, error } = await getClientes();
  const vendedorFilter =
    typeof sp.vendedor === 'string' ? sp.vendedor : '';
  const provinciaFilter =
    typeof sp.provincia === 'string' ? sp.provincia : '';

  // Enriquecemos clientes con lat/lng sinteticos por provincia (demo visual)
  // hasta que la API exponga coordenadas reales (P6+).
  const clientesWithGeo: ClienteWithGeo[] = data.map((c, idx) => {
    const base = PROVINCE_CENTROIDS[c.provincia ?? ''] ?? null;
    if (!base) return c;
    // Spread sintetico pequen&#771;o alrededor del centroide.
    const jitterLat = ((idx * 37) % 100) / 1000 - 0.05;
    const jitterLng = ((idx * 53) % 100) / 1000 - 0.05;
    return {
      ...c,
      lat: base.lat + jitterLat,
      lng: base.lng + jitterLng,
    };
  });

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

  return (
    <section
      data-testid="mapa-page"
      style={{
        padding: spacing['3xl'],
        maxWidth: 1280,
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
          Mapa Argentina
        </h1>
        <p
          style={{
            color: colors.textSecondary,
            margin: `${spacing.base} 0 0`,
          }}
        >
          Clientes por provincia + layers de departamentos. Base OSM.
          {data.length > 0 && ` ${data.length} clientes cargados.`}
        </p>
      </header>

      <form
        method="get"
        data-testid="mapa-filters"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
          gap: spacing.lg,
          marginBottom: spacing['3xl'],
          padding: spacing['2xl'],
          background: colors.card,
          border: `1px solid ${colors.border}`,
          borderRadius: radius.lg,
        }}
      >
        <select
          name="vendedor"
          defaultValue={vendedorFilter}
          aria-label="Filtrar por vendedor"
          data-testid="mapa-vendedor-filter"
          style={{
            padding: '9px 12px',
            borderRadius: radius.sm,
            border: `1px solid ${colors.borderLight}`,
            fontSize: typography.sizes.base,
            minHeight: 44,
            background: colors.card,
            fontFamily: typography.fontFamily,
          }}
        >
          <option value="">(Todos los vendedores)</option>
          {vendedores.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
        <select
          name="provincia"
          defaultValue={provinciaFilter}
          aria-label="Filtrar por provincia"
          data-testid="mapa-provincia-filter"
          style={{
            padding: '9px 12px',
            borderRadius: radius.sm,
            border: `1px solid ${colors.borderLight}`,
            fontSize: typography.sizes.base,
            minHeight: 44,
            background: colors.card,
            fontFamily: typography.fontFamily,
          }}
        >
          <option value="">(Todas las provincias)</option>
          {provincias.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <button
          type="submit"
          data-testid="mapa-filter-btn"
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
          Aplicar
        </button>
      </form>

      {error && (
        <p role="alert" style={{ color: colors.danger }}>
          Error cargando clientes para el mapa: {error}
        </p>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1fr) 280px',
          gap: spacing.xl,
          alignItems: 'start',
        }}
      >
        <MapView
          clientes={clientesWithGeo}
          vendedorFilter={vendedorFilter || undefined}
          provinciaFilter={provinciaFilter || undefined}
        />
        <aside
          data-testid="mapa-side-drawer"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: spacing.xl,
          }}
        >
          <MapaLegend vendedores={vendedores} />
          <Card
            title="Clientes"
            subtitle={`${clientesWithGeo.length} con ubicacio&#769;n`}
            padded
          >
            <ul
              style={{
                listStyle: 'none',
                padding: 0,
                margin: 0,
                display: 'flex',
                flexDirection: 'column',
                gap: spacing.base,
                maxHeight: 400,
                overflowY: 'auto',
              }}
            >
              {clientesWithGeo
                .filter((c) => {
                  if (vendedorFilter && c.vendedorId !== vendedorFilter)
                    return false;
                  if (provinciaFilter && c.provincia !== provinciaFilter)
                    return false;
                  return true;
                })
                .slice(0, 50)
                .map((c) => (
                  <li key={c.id}>
                    <a
                      href={`/clientes/${encodeURIComponent(c.id)}`}
                      style={{
                        textDecoration: 'none',
                        color: colors.text,
                        display: 'block',
                        padding: spacing.base,
                        borderRadius: radius.sm,
                        fontSize: typography.sizes.sm,
                        borderLeft: `3px solid ${colors.primary}`,
                        background: colors.bgSecondary,
                      }}
                    >
                      <strong style={{ display: 'block' }}>
                        {c.razonSocial}
                      </strong>
                      <span style={{ color: colors.textSecondary }}>
                        {c.provincia ?? '—'} · {c.vendedorId ?? '—'}
                      </span>
                    </a>
                  </li>
                ))}
            </ul>
          </Card>
        </aside>
      </div>
    </section>
  );
}

// Centroides aproximados de provincias AR (coordenadas publicas, no sensibles).
const PROVINCE_CENTROIDS: Record<string, { lat: number; lng: number }> = {
  'Buenos Aires': { lat: -36.6769, lng: -60.5588 },
  'CABA': { lat: -34.6037, lng: -58.3816 },
  'Ciudad Autónoma de Buenos Aires': { lat: -34.6037, lng: -58.3816 },
  'Catamarca': { lat: -28.4696, lng: -65.7795 },
  'Chaco': { lat: -26.3864, lng: -60.7658 },
  'Chubut': { lat: -43.4106, lng: -68.5916 },
  'Córdoba': { lat: -31.4201, lng: -64.1888 },
  'Corrientes': { lat: -28.7395, lng: -57.9397 },
  'Entre Ríos': { lat: -32.0588, lng: -59.2014 },
  'Formosa': { lat: -25.0689, lng: -59.9847 },
  'Jujuy': { lat: -23.3094, lng: -65.7565 },
  'La Pampa': { lat: -37.1315, lng: -65.4409 },
  'La Rioja': { lat: -29.6866, lng: -67.5025 },
  'Mendoza': { lat: -34.6133, lng: -68.8272 },
  'Misiones': { lat: -26.9803, lng: -54.4703 },
  'Neuquén': { lat: -38.9517, lng: -70.0813 },
  'Río Negro': { lat: -40.4082, lng: -67.2297 },
  'Salta': { lat: -24.7883, lng: -64.4316 },
  'San Juan': { lat: -30.8653, lng: -68.8894 },
  'San Luis': { lat: -33.7577, lng: -66.0281 },
  'Santa Cruz': { lat: -48.6182, lng: -70.0237 },
  'Santa Fe': { lat: -30.7069, lng: -60.9498 },
  'Santiago del Estero': { lat: -27.7834, lng: -63.2676 },
  'Tierra del Fuego': { lat: -54.806, lng: -68.303 },
  'Tucumán': { lat: -26.9478, lng: -65.3647 },
};
