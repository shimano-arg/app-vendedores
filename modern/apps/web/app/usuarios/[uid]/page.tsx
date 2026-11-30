import { fetchApi } from '../../../lib/api-client';
import type { User } from '@shimano/shared';

interface Params {
  readonly uid: string;
}

export default async function UsuarioDetailPage({
  params,
}: {
  readonly params: Promise<Params>;
}) {
  const { uid } = await params;
  const res = await fetchApi<User>(`/usuarios/${encodeURIComponent(uid)}`);
  if (!res.ok) {
    return (
      <section style={{ padding: '2rem', maxWidth: 640, margin: '0 auto' }}>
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
    <section style={{ padding: '2rem', maxWidth: 640, margin: '0 auto' }}>
      <h1>{u.displayName ?? u.uid}</h1>
      <dl>
        <dt>UID</dt>
        <dd style={{ fontFamily: 'monospace' }}>{u.uid}</dd>
        <dt>Email</dt>
        <dd>{u.email ?? '—'}</dd>
        <dt>Rol</dt>
        <dd>
          <strong>{u.role}</strong>
        </dd>
        <dt>Vendedor</dt>
        <dd>{u.vendorKey ?? '—'}</dd>
        <dt>Activo</dt>
        <dd>{u.active ? 'Sí' : 'No'}</dd>
        <dt>Ultimo login</dt>
        <dd>{u.lastLoginAt ?? '—'}</dd>
      </dl>
    </section>
  );
}
