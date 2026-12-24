import Link from 'next/link';
import { fetchApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import type { UserListResponse, User } from '@shimano/shared';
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
 * R24 P5.E — /usuarios con estilo legacy admin del design-system.
 *
 * Reemplaza la tabla provisoria por un layout Apple (Card contenedora,
 * tabla con headers uppercase, badges por rol). Preserva TODOS los
 * data-testid previos: `usuarios-page`, `usuarios-tabla`, `usuarios-total`,
 * `usuarios-row-<uid>`, `usuarios-buscar`, `usuarios-nuevo`, `usuarios-prev`,
 * `usuarios-next`. Mantiene la paginacion GET y la logica de token.
 *
 * Admin-only (RBAC server-side en el API).
 */

interface SearchParams {
  readonly q?: string;
  readonly limit?: string;
  readonly offset?: string;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function clampLimit(raw: string | undefined): number {
  if (!raw) return DEFAULT_LIMIT;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LIMIT;
  return Math.min(n, MAX_LIMIT);
}
function clampOffset(raw: string | undefined): number {
  if (!raw) return 0;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

function roleBadgeVariant(
  role: User['role'],
): 'info' | 'success' | 'warning' | 'neutral' {
  switch (role) {
    case 'admin':
      return 'warning';
    case 'vendedor':
      return 'info';
    case 'vde':
      return 'success';
    case 'reader':
    default:
      return 'neutral';
  }
}

export default async function UsuariosPage(
  props: {
    readonly searchParams?: Promise<SearchParams>;
  } = {},
) {
  const sp = (await props.searchParams) ?? {};
  const token = await getAuthToken();

  const limit = clampLimit(sp.limit);
  const offset = clampOffset(sp.offset);
  const q = sp.q?.trim();

  const qs = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  if (q) qs.set('q', q);

  const result = await fetchApi<UserListResponse>(`/usuarios?${qs.toString()}`, {
    token,
  });

  if (!result.ok) {
    return (
      <section
        data-testid="usuarios-error"
        style={{
          padding: spacing['3xl'],
          maxWidth: 720,
          margin: '0 auto',
          fontFamily: typography.fontFamily,
        }}
      >
        <h1 style={{ fontSize: typography.sizes.xl, color: colors.text }}>Usuarios</h1>
        <div
          role="alert"
          style={{
            padding: spacing.xl,
            background: '#fde5e4',
            color: '#9b1a13',
            borderRadius: radius.sm,
            border: `1px solid ${colors.danger}`,
          }}
        >
          No se pudo cargar el listado ({result.error.error}
          {result.error.status > 0 ? ` · HTTP ${result.error.status}` : ''}).
        </div>
        <p style={{ marginTop: spacing.lg, color: colors.textSecondary }}>
          Solo usuarios con rol <strong>admin</strong> pueden acceder. Logueate
          con una cuenta admin y volvé a cargar.
        </p>
      </section>
    );
  }

  const total = result.data.total;
  const showingTo = Math.min(offset + limit, total);
  const prevOffset = Math.max(0, offset - limit);
  const nextOffset = offset + limit;
  const hasPrev = offset > 0;
  const hasNext = nextOffset < total;

  const paramsForPage = (newOffset: number): string => {
    const u = new URLSearchParams();
    if (q) u.set('q', q);
    u.set('limit', String(limit));
    u.set('offset', String(newOffset));
    return `/usuarios?${u.toString()}`;
  };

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
    userSelect: 'none' as const,
  };
  const tdStyle = {
    padding: `${spacing.lg} ${spacing.xl}`,
    borderBottom: `1px solid ${colors.border}`,
    color: colors.text,
  };

  return (
    <section
      data-testid="usuarios-page"
      style={{
        padding: `${spacing['3xl']} ${spacing.xl}`,
        maxWidth: 1100,
        margin: '0 auto',
        fontFamily: typography.fontFamily,
      }}
    >
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: spacing.lg,
          marginBottom: spacing.xl,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h1
            style={{
              margin: 0,
              fontSize: typography.sizes.xl,
              fontWeight: typography.weights.bold,
              color: colors.text,
              letterSpacing: typography.letterSpacing.tight,
            }}
          >
            Usuarios
          </h1>
          <p
            style={{
              margin: `${spacing.base} 0 0`,
              fontSize: typography.sizes.base,
              color: colors.textSecondary,
            }}
          >
            Total: <strong data-testid="usuarios-total">{total}</strong>
            {total > 0 ? (
              <>
                {' · mostrando '}
                {offset + 1}-{showingTo}
              </>
            ) : null}
          </p>
        </div>
        <Link
          href="/admin/usuarios/nuevo"
          data-testid="usuarios-nuevo"
          style={{ textDecoration: 'none' }}
        >
          <Button variant="primary" size="md">
            + Nuevo usuario
          </Button>
        </Link>
      </header>

      <Card padded={false} style={{ overflow: 'hidden' }}>
        <form
          method="get"
          aria-label="Buscar usuarios"
          style={{
            display: 'flex',
            gap: spacing.base,
            alignItems: 'center',
            padding: `${spacing.lg} ${spacing.xl}`,
            borderBottom: `1px solid ${colors.border}`,
            flexWrap: 'wrap',
          }}
        >
          <input
            type="text"
            name="q"
            defaultValue={q ?? ''}
            placeholder="Buscar por UID, email o nombre"
            data-testid="usuarios-buscar"
            aria-label="Buscar usuarios"
            style={{
              flex: 1,
              minWidth: 220,
              padding: '9px 12px',
              border: `1px solid ${colors.borderLight}`,
              borderRadius: radius.sm,
              fontSize: typography.sizes.base,
              fontFamily: typography.fontFamily,
              minHeight: 40,
              background: colors.card,
              color: colors.text,
            }}
          />
          <input type="hidden" name="limit" value={String(limit)} />
          <Button type="submit" variant="secondary" size="md">
            Buscar
          </Button>
        </form>

        <div className="sv-table-wrap" data-testid="usuarios-tabla">
          <table
            style={{
              width: '100%',
              borderCollapse: 'collapse',
              fontFamily: typography.fontFamily,
              fontSize: typography.sizes.base,
              background: colors.card,
            }}
          >
            <thead>
              <tr>
                <th style={thStyle}>UID</th>
                <th style={thStyle}>Nombre</th>
                <th style={thStyle}>Email</th>
                <th style={thStyle}>Rol</th>
                <th style={thStyle}>Vendedor</th>
                <th style={thStyle}>Activo</th>
              </tr>
            </thead>
            <tbody>
              {result.data.data.map((u) => (
                <tr
                  key={u.uid}
                  data-testid={`usuarios-row-${u.uid}`}
                  style={{}}
                >
                  <td style={{ ...tdStyle, fontFamily: 'ui-monospace, Menlo, monospace' }}>
                    <Link
                      href={`/usuarios/${encodeURIComponent(u.uid)}`}
                      style={{ color: colors.primary, textDecoration: 'none' }}
                    >
                      {u.uid}
                    </Link>
                  </td>
                  <td style={tdStyle}>{u.displayName ?? '—'}</td>
                  <td style={tdStyle}>{u.email ?? '—'}</td>
                  <td style={tdStyle}>
                    <Badge variant={roleBadgeVariant(u.role)}>{u.role}</Badge>
                  </td>
                  <td style={tdStyle}>{u.vendorKey ?? '—'}</td>
                  <td style={tdStyle}>
                    {u.active ? (
                      <Badge variant="success">Sí</Badge>
                    ) : (
                      <Badge variant="neutral">No</Badge>
                    )}
                  </td>
                </tr>
              ))}
              {result.data.data.length === 0 && (
                <tr>
                  <td
                    colSpan={6}
                    style={{
                      ...tdStyle,
                      textAlign: 'center',
                      fontStyle: 'italic',
                      color: colors.textSecondary,
                    }}
                  >
                    Sin resultados.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {(hasPrev || hasNext) && (
          <nav
            aria-label="Paginacion"
            style={{
              display: 'flex',
              gap: spacing.lg,
              padding: `${spacing.lg} ${spacing.xl}`,
              borderTop: `1px solid ${colors.border}`,
              fontSize: typography.sizes.sm,
              background: colors.bgSecondary,
            }}
          >
            {hasPrev ? (
              <Link
                href={paramsForPage(prevOffset)}
                data-testid="usuarios-prev"
                style={{ color: colors.primary, textDecoration: 'none' }}
              >
                ← Anterior
              </Link>
            ) : (
              <span style={{ color: colors.textSecondary }}>← Anterior</span>
            )}
            {hasNext ? (
              <Link
                href={paramsForPage(nextOffset)}
                data-testid="usuarios-next"
                style={{ color: colors.primary, textDecoration: 'none' }}
              >
                Siguiente →
              </Link>
            ) : (
              <span style={{ color: colors.textSecondary }}>Siguiente →</span>
            )}
          </nav>
        )}
      </Card>
    </section>
  );
}
