import Link from 'next/link';
import { fetchApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import { Alert, ErrorPanel } from '../components/Feedback';
import {
  Card,
  Badge,
  colors,
  radius,
  spacing,
  typography,
} from '../../src/design-system';

/**
 * R24 P5.E — /admin dashboard con cards estilo Apple del design-system.
 *
 * Reemplaza el layout provisorio de R17 Frente B por una grilla de cards
 * (Usuarios, Permisos, Config, Logs). Preserva el probe de rol admin
 * via GET /usuarios?limit=1 (200 = admin, 403 = no admin).
 *
 * Reglas:
 *   - Solo tokens del design-system.
 *   - data-testid en cada card + root section.
 */

interface AdminCardConfig {
  readonly href: string;
  readonly title: string;
  readonly description: string;
  readonly testId: string;
  readonly badge?: { label: string; variant: 'info' | 'warning' | 'neutral' };
  readonly disabled?: boolean;
}

const ADMIN_CARDS: readonly AdminCardConfig[] = [
  {
    href: '/admin/usuarios',
    title: 'Usuarios',
    description:
      'Alta, baja y edición de cuentas. Rol, vendorKey y estado activo. Requiere rol admin.',
    testId: 'admin-card-usuarios',
  },
  {
    href: '/admin/permisos',
    title: 'Permisos',
    description:
      'Grid rol × recurso × acción. Lectura global; edición limitada a admin.',
    testId: 'admin-card-permisos',
  },
  {
    href: '/notifications',
    title: 'Notificaciones',
    description: 'Cola y historial de notificaciones por canal (in_app, email, push).',
    testId: 'admin-card-notificaciones',
  },
  {
    href: '/admin',
    title: 'Configuración',
    description:
      'Flags operativos, cron y toggles. Próximamente — vista server-side.',
    testId: 'admin-card-config',
    badge: { label: 'Próximamente', variant: 'neutral' },
    disabled: true,
  },
  {
    href: '/admin',
    title: 'Logs de operación',
    description:
      'Auditoría de operaciones y errores server-side. Próximamente — stub en Hono.',
    testId: 'admin-card-logs',
    badge: { label: 'Próximamente', variant: 'neutral' },
    disabled: true,
  },
];

export default async function AdminHome() {
  const token = await getAuthToken();
  const probe = await fetchApi<unknown>('/usuarios?limit=1', { token });
  const isAdmin = probe.ok;
  const probeStatus = probe.ok ? 200 : probe.error.status;

  if (!probe.ok && probe.error.status !== 403) {
    return (
      <ErrorPanel
        title="Admin"
        status={probe.error.status}
        error={probe.error.error}
        code={probe.error.code}
      />
    );
  }

  return (
    <section
      data-testid="admin-page"
      style={{
        padding: `${spacing['3xl']} ${spacing.xl}`,
        maxWidth: 1100,
        margin: '0 auto',
        fontFamily: typography.fontFamily,
      }}
    >
      <header style={{ marginBottom: spacing['2xl'] }}>
        <h1
          style={{
            margin: 0,
            fontSize: typography.sizes.xl,
            fontWeight: typography.weights.bold,
            color: colors.text,
            letterSpacing: typography.letterSpacing.tight,
          }}
        >
          Admin
        </h1>
        <p
          style={{
            margin: `${spacing.base} 0 0`,
            fontSize: typography.sizes.base,
            color: colors.textSecondary,
          }}
        >
          Panel de administración. Las secciones gatean por rol en el API.
        </p>
      </header>

      {isAdmin ? (
        <Alert variant="success">
          Sesión con rol admin reconocida (HTTP {probeStatus}).
        </Alert>
      ) : (
        <Alert variant="warning">
          No sos admin. Las secciones muestran lectura solamente; las acciones
          responden 403 server-side.
        </Alert>
      )}

      <nav
        aria-label="Secciones administrativas"
        data-testid="admin-cards"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
          gap: spacing.xl,
          marginTop: spacing.xl,
        }}
      >
        {ADMIN_CARDS.map((c) => (
          <AdminCard key={c.testId} config={c} />
        ))}
      </nav>

      <p
        style={{
          marginTop: spacing['3xl'],
          fontSize: typography.sizes.sm,
          color: colors.textSecondary,
        }}
      >
        Las rutas top-level <Link href="/usuarios">/usuarios</Link> y{' '}
        <Link href="/permisos">/permisos</Link> siguen funcionando como alias.
      </p>
    </section>
  );
}

function AdminCard({ config }: { readonly config: AdminCardConfig }) {
  const content = (
    <Card
      data-testid={config.testId}
      style={{
        height: '100%',
        opacity: config.disabled ? 0.65 : 1,
        cursor: config.disabled ? 'not-allowed' : 'pointer',
        transition: 'transform 180ms ease-out, box-shadow 180ms ease-out',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: spacing.lg,
        }}
      >
        <strong
          style={{
            fontSize: typography.sizes.md,
            color: colors.text,
            fontWeight: typography.weights.bold,
          }}
        >
          {config.title}
        </strong>
        {config.badge ? (
          <Badge variant={config.badge.variant}>{config.badge.label}</Badge>
        ) : null}
      </div>
      <p
        style={{
          margin: `${spacing.base} 0 0`,
          fontSize: typography.sizes.base,
          color: colors.textSecondary,
          lineHeight: 1.5,
        }}
      >
        {config.description}
      </p>
    </Card>
  );

  if (config.disabled) {
    return <div aria-disabled="true">{content}</div>;
  }
  return (
    <Link
      href={config.href}
      data-testid={`${config.testId}-link`}
      style={{
        textDecoration: 'none',
        color: 'inherit',
        display: 'block',
        borderRadius: radius.lg,
      }}
    >
      {content}
    </Link>
  );
}
