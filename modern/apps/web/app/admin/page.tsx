import Link from 'next/link';
import { fetchApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import { Alert, ErrorPanel } from '../components/Feedback';

/**
 * R17 Frente B — Namespace /admin (landing).
 *
 * Agrupa las secciones administrativas (usuarios, permisos) con
 * role-based gating. El API ya aplica requireRole('admin') en los
 * endpoints, aqui mostramos atajos y el estado del acceso segun si el
 * check de permisos da 403 o 200.
 */

export default async function AdminHome() {
  const token = await getAuthToken();
  // El endpoint /usuarios?limit=1 funciona como "probe" de rol admin.
  // Si responde 200, somos admin; si 403, no.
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
    <section style={{ padding: '2rem', maxWidth: 820, margin: '0 auto' }}>
      <h1>Admin</h1>
      {isAdmin ? (
        <Alert variant="success">Sesion con rol admin reconocida (HTTP {probeStatus}).</Alert>
      ) : (
        <Alert variant="warning">
          No sos admin. Las secciones listan en modo lectura y las acciones
          respondern 403 server-side.
        </Alert>
      )}

      <nav
        aria-label="Admin"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
          gap: '1rem',
          marginTop: '1rem',
        }}
      >
        <AdminCard
          href="/admin/usuarios"
          title="Usuarios"
          description="Alta/baja/edicion de cuentas. Requiere rol admin."
        />
        <AdminCard
          href="/admin/permisos"
          title="Permisos"
          description="Grid por rol/recurso/accion. Lectura global, edicion admin."
        />
      </nav>

      <p style={{ marginTop: '2rem', fontSize: 13, color: '#666' }}>
        Las rutas top-level <Link href="/usuarios">/usuarios</Link> y{' '}
        <Link href="/permisos">/permisos</Link> siguen funcionando como alias.
      </p>
    </section>
  );
}

function AdminCard({
  href,
  title,
  description,
}: {
  readonly href: string;
  readonly title: string;
  readonly description: string;
}) {
  return (
    <Link
      href={href}
      style={{
        display: 'block',
        padding: '1rem',
        border: '1px solid #ddd',
        borderRadius: 4,
        textDecoration: 'none',
        color: '#111',
      }}
    >
      <strong style={{ fontSize: 16 }}>{title}</strong>
      <p style={{ margin: '0.5rem 0 0 0', fontSize: 13, color: '#555' }}>{description}</p>
    </Link>
  );
}
