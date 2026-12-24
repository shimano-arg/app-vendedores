import Link from 'next/link';
import { fetchApi } from '../../../lib/api-client';
import { getAuthToken } from '../../../lib/auth-token';
import type { User } from '@shimano/shared';
import {
  Badge,
  Button,
  Card,
  colors,
  spacing,
  typography,
} from '../../../src/design-system';

/**
 * R24 P5.E — detalle de usuario con estilo apple-design.
 *
 * Preserva data-testids: usuario-detalle, usuario-uid, usuario-email,
 * usuario-rol, usuario-vendor, usuario-activo, usuario-editar-link.
 */

interface Params {
  readonly uid: string;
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

export default async function UsuarioDetailPage({
  params,
}: {
  readonly params: Promise<Params>;
}) {
  const { uid } = await params;
  const token = await getAuthToken();
  const res = await fetchApi<User>(`/usuarios/${encodeURIComponent(uid)}`, {
    token,
  });
  if (!res.ok) {
    return (
      <section
        data-testid="usuario-detalle-error"
        style={{
          padding: spacing['3xl'],
          maxWidth: 640,
          margin: '0 auto',
          fontFamily: typography.fontFamily,
        }}
      >
        <h1 style={{ color: colors.text }}>Usuario</h1>
        <p role="alert" style={{ color: colors.danger }}>
          No se pudo cargar: {res.error.error}
          {res.error.status > 0 ? ` · HTTP ${res.error.status}` : ''}.
        </p>
      </section>
    );
  }
  const u = res.data;

  const dtStyle = {
    fontSize: typography.sizes.sm,
    color: colors.textSecondary,
    fontWeight: typography.weights.semibold,
    letterSpacing: typography.letterSpacing.wide,
    textTransform: 'uppercase' as const,
    margin: `${spacing.lg} 0 ${spacing.sm}`,
  };
  const ddStyle = {
    margin: 0,
    fontSize: typography.sizes.base,
    color: colors.text,
  };

  return (
    <section
      data-testid="usuario-detalle"
      style={{
        padding: `${spacing['3xl']} ${spacing.xl}`,
        maxWidth: 760,
        margin: '0 auto',
        fontFamily: typography.fontFamily,
      }}
    >
      <nav
        aria-label="Breadcrumb"
        style={{
          fontSize: typography.sizes.sm,
          marginBottom: spacing.lg,
          color: colors.textSecondary,
        }}
      >
        <Link href="/usuarios" style={{ color: colors.primary, textDecoration: 'none' }}>
          Usuarios
        </Link>
        {' · '}
        <span style={{ color: colors.textSecondary }}>{uid.slice(0, 24)}</span>
      </nav>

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
            {u.displayName ?? u.uid}
          </h1>
          <p
            style={{
              margin: `${spacing.sm} 0 0`,
              fontSize: typography.sizes.sm,
              color: colors.textSecondary,
            }}
          >
            {u.email ?? 'sin email'}
          </p>
        </div>
        <Link
          href={`/admin/usuarios/${encodeURIComponent(u.uid)}/editar`}
          data-testid="usuario-editar-link"
          style={{ textDecoration: 'none' }}
        >
          <Button variant="primary" size="md">
            Editar
          </Button>
        </Link>
      </header>

      <Card title="Identidad">
        <dl style={{ margin: 0 }}>
          <dt style={dtStyle}>UID</dt>
          <dd
            data-testid="usuario-uid"
            style={{ ...ddStyle, fontFamily: 'ui-monospace, Menlo, monospace' }}
          >
            {u.uid}
          </dd>
          <dt style={dtStyle}>Email</dt>
          <dd data-testid="usuario-email" style={ddStyle}>
            {u.email ?? '—'}
          </dd>
          <dt style={dtStyle}>Rol</dt>
          <dd style={ddStyle}>
            <Badge variant={roleBadgeVariant(u.role)}>
              <strong data-testid="usuario-rol">{u.role}</strong>
            </Badge>
          </dd>
          <dt style={dtStyle}>Vendedor</dt>
          <dd data-testid="usuario-vendor" style={ddStyle}>
            {u.vendorKey ?? '—'}
          </dd>
          <dt style={dtStyle}>Activo</dt>
          <dd data-testid="usuario-activo" style={ddStyle}>
            {u.active ? (
              <Badge variant="success">Sí</Badge>
            ) : (
              <Badge variant="danger">No</Badge>
            )}
          </dd>
          <dt style={dtStyle}>Último login</dt>
          <dd style={ddStyle}>{u.lastLoginAt ?? '—'}</dd>
        </dl>
      </Card>
    </section>
  );
}
