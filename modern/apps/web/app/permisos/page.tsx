import { fetchApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import type { PermissionListResponse, Resource } from '@shimano/shared';
import {
  Badge,
  Button,
  Card,
  colors,
  radius,
  spacing,
  typography,
} from '../../src/design-system';

/**
 * R24 P5.E — /permisos con grid rol × recurso × accion estilo legacy
 * sobre design-system Apple.
 *
 * Preserva data-testids: permisos-page, permisos-total, permisos-error,
 * permisos-filtro-recurso, permisos-grupo-<recurso>.
 *
 * Catalogo read-only. requireAuth sin requireRole en el API. El filtro
 * por recurso es progressive enhancement via GET.
 */

interface SearchParams {
  readonly recurso?: string;
}

const RESOURCES: readonly Resource[] = [
  'catalog',
  'productos',
  'clientes',
  'vendedores',
  'usuarios',
  'permisos',
  'pedidos',
];

const ROLE_ORDER: readonly string[] = ['admin', 'vendedor', 'vde', 'reader'];

function roleBadgeVariant(
  role: string,
): 'info' | 'success' | 'warning' | 'neutral' {
  switch (role) {
    case 'admin':
      return 'warning';
    case 'vendedor':
      return 'info';
    case 'vde':
      return 'success';
    default:
      return 'neutral';
  }
}

export default async function PermisosPage(
  props: {
    readonly searchParams?: Promise<SearchParams>;
  } = {},
) {
  const sp = (await props.searchParams) ?? {};
  const token = await getAuthToken();

  const qs = new URLSearchParams({ limit: '200' });
  if (sp.recurso && RESOURCES.includes(sp.recurso as Resource)) {
    qs.set('resource', sp.recurso);
  }

  const result = await fetchApi<PermissionListResponse>(
    `/permisos?${qs.toString()}`,
    { token },
  );
  if (!result.ok) {
    return (
      <section
        data-testid="permisos-error"
        style={{
          padding: spacing['3xl'],
          maxWidth: 720,
          margin: '0 auto',
          fontFamily: typography.fontFamily,
        }}
      >
        <h1 style={{ color: colors.text }}>Permisos</h1>
        <div
          role="alert"
          style={{
            padding: spacing.xl,
            background: '#fde5e4',
            color: '#9b1a13',
            border: `1px solid ${colors.danger}`,
            borderRadius: radius.sm,
          }}
        >
          No se pudo cargar el catálogo ({result.error.error}
          {result.error.status > 0 ? ` · HTTP ${result.error.status}` : ''}).
        </div>
        <p style={{ marginTop: spacing.lg, color: colors.textSecondary }}>
          Es probable que falte autenticación. Logueate y volvé a cargar.
        </p>
      </section>
    );
  }

  // Agrupamos por recurso para visualizacion compacta.
  const byResource = new Map<string, typeof result.data.data>();
  for (const p of result.data.data) {
    const arr = byResource.get(p.resource) ?? [];
    arr.push(p);
    byResource.set(p.resource, arr);
  }

  const thStyle = {
    textAlign: 'left' as const,
    padding: `${spacing.lg} ${spacing.xl}`,
    borderBottom: `1px solid ${colors.border}`,
    color: colors.textSecondary,
    fontSize: typography.sizes.sm,
    fontWeight: typography.weights.semibold,
    letterSpacing: typography.letterSpacing.wide,
    textTransform: 'uppercase' as const,
    background: colors.bgSecondary,
  };
  const tdStyle = {
    padding: `${spacing.lg} ${spacing.xl}`,
    borderBottom: `1px solid ${colors.border}`,
    color: colors.text,
    fontSize: typography.sizes.base,
  };

  return (
    <section
      data-testid="permisos-page"
      style={{
        padding: `${spacing['3xl']} ${spacing.xl}`,
        maxWidth: 1100,
        margin: '0 auto',
        fontFamily: typography.fontFamily,
      }}
    >
      <header style={{ marginBottom: spacing.xl }}>
        <h1
          style={{
            margin: 0,
            fontSize: typography.sizes.xl,
            fontWeight: typography.weights.bold,
            color: colors.text,
            letterSpacing: typography.letterSpacing.tight,
          }}
        >
          Permisos
        </h1>
        <p
          style={{
            margin: `${spacing.base} 0 0`,
            fontSize: typography.sizes.base,
            color: colors.textSecondary,
          }}
        >
          Catálogo rol × recurso × acción. Total:{' '}
          <strong data-testid="permisos-total">{result.data.total}</strong>{' '}
          permisos activos.
        </p>
      </header>

      <Card padded={false} style={{ marginBottom: spacing.xl }}>
        <form
          method="get"
          aria-label="Filtrar permisos"
          style={{
            display: 'flex',
            gap: spacing.base,
            alignItems: 'center',
            padding: `${spacing.lg} ${spacing.xl}`,
            flexWrap: 'wrap',
          }}
        >
          <label
            htmlFor="permisos-recurso"
            style={{
              fontSize: typography.sizes.sm,
              color: colors.textSecondary,
              fontWeight: typography.weights.semibold,
              textTransform: 'uppercase',
              letterSpacing: typography.letterSpacing.wide,
            }}
          >
            Recurso
          </label>
          <select
            id="permisos-recurso"
            name="recurso"
            defaultValue={sp.recurso ?? ''}
            data-testid="permisos-filtro-recurso"
            style={{
              padding: '9px 12px',
              border: `1px solid ${colors.borderLight}`,
              borderRadius: radius.sm,
              fontSize: typography.sizes.base,
              fontFamily: typography.fontFamily,
              background: colors.card,
              color: colors.text,
              minHeight: 40,
              minWidth: 160,
            }}
          >
            <option value="">(todos)</option>
            {RESOURCES.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
          <Button type="submit" variant="secondary" size="md">
            Filtrar
          </Button>
        </form>
      </Card>

      <div style={{ display: 'grid', gap: spacing.xl }}>
        {[...byResource.entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([resource, perms]) => (
            <Card
              key={resource}
              data-testid={`permisos-grupo-${resource}`}
              title={
                <span style={{ textTransform: 'capitalize' }}>{resource}</span>
              }
              subtitle={`${perms.length} permisos`}
              padded={false}
            >
              <div className="sv-table-wrap">
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      <th style={thStyle}>Rol</th>
                      <th style={thStyle}>Acción</th>
                      <th style={thStyle}>Scope</th>
                    </tr>
                  </thead>
                  <tbody>
                    {perms
                      .slice()
                      .sort((a, b) => {
                        const ra = ROLE_ORDER.indexOf(a.role);
                        const rb = ROLE_ORDER.indexOf(b.role);
                        if (ra !== rb) return ra - rb;
                        return a.action.localeCompare(b.action);
                      })
                      .map((p) => (
                        <tr key={p.id}>
                          <td style={tdStyle}>
                            <Badge variant={roleBadgeVariant(p.role)}>
                              {p.role}
                            </Badge>
                          </td>
                          <td
                            style={{
                              ...tdStyle,
                              fontFamily: 'ui-monospace, Menlo, monospace',
                            }}
                          >
                            {p.action}
                          </td>
                          <td style={tdStyle}>
                            {p.vendorScoped ? (
                              <Badge variant="info">vendor-scoped</Badge>
                            ) : (
                              <Badge variant="neutral">global</Badge>
                            )}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </Card>
          ))}
        {byResource.size === 0 && (
          <Card>
            <p
              style={{
                textAlign: 'center',
                color: colors.textSecondary,
                fontStyle: 'italic',
                margin: 0,
              }}
            >
              Sin permisos para el filtro actual.
            </p>
          </Card>
        )}
      </div>
    </section>
  );
}
