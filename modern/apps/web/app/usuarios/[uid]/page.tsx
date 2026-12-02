import Link from 'next/link';
import { fetchApi } from '../../../lib/api-client';
import { getAuthToken } from '../../../lib/auth-token';
import type { User } from '@shimano/shared';

/**
 * R14 §10 Bloque A — detalle de usuario (admin-only, Server Component).
 *
 * R24 P1.A-i: propaga token Bearer y linkea a /admin/usuarios/:uid/editar
 * para rol admin. La edicion se delega a /admin/usuarios para alinearse
 * con la nav de R17 Frente B (gating por namespace /admin/*).
 */

interface Params {
  readonly uid: string;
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
        style={{ padding: '2rem', maxWidth: 640, margin: '0 auto' }}
      >
        <h1>Usuario</h1>
        <p role="alert" style={{ color: '#a00' }}>
          No se pudo cargar: {res.error.error}
          {res.error.status > 0 ? ` · HTTP ${res.error.status}` : ''}.
        </p>
      </section>
    );
  }
  const u = res.data;
  return (
    <section
      data-testid="usuario-detalle"
      style={{ padding: '2rem', maxWidth: 640, margin: '0 auto' }}
    >
      <header style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
        <h1 style={{ margin: 0 }}>{u.displayName ?? u.uid}</h1>
        <Link
          href={`/admin/usuarios/${encodeURIComponent(u.uid)}/editar`}
          data-testid="usuario-editar-link"
          style={{
            padding: '0.3rem 0.6rem',
            background: '#2563eb',
            color: 'white',
            borderRadius: 4,
            textDecoration: 'none',
            fontSize: 12,
          }}
        >
          Editar
        </Link>
      </header>
      <dl>
        <dt>UID</dt>
        <dd data-testid="usuario-uid" style={{ fontFamily: 'monospace' }}>
          {u.uid}
        </dd>
        <dt>Email</dt>
        <dd data-testid="usuario-email">{u.email ?? '—'}</dd>
        <dt>Rol</dt>
        <dd>
          <strong data-testid="usuario-rol">{u.role}</strong>
        </dd>
        <dt>Vendedor</dt>
        <dd data-testid="usuario-vendor">{u.vendorKey ?? '—'}</dd>
        <dt>Activo</dt>
        <dd data-testid="usuario-activo">{u.active ? 'Sí' : 'No'}</dd>
        <dt>Ultimo login</dt>
        <dd>{u.lastLoginAt ?? '—'}</dd>
      </dl>
    </section>
  );
}
