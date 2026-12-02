import Link from 'next/link';
import type { User } from '@shimano/shared';
import {
  updateUsuarioAction,
  deactivateUsuarioAction,
} from '../../actions';
import { getAuthToken } from '../../../../../lib/auth-token';
import { fetchApi } from '../../../../../lib/api-client';
import { Alert, ErrorPanel } from '../../../../components/Feedback';

/**
 * R24 P1.A-i (2026-12-02) — Pantalla /admin/usuarios/[uid]/editar.
 *
 * Admin-only. Carga el usuario via GET /usuarios/:uid y expone forms
 * para:
 *   - updateUsuarioAction (PUT /usuarios/:uid) — rol, vendorKey, activo,
 *     email, displayName.
 *   - deactivateUsuarioAction (DELETE /usuarios/:uid) — soft delete.
 *
 * Progressive enhancement: funciona sin JS client. El API es la fuente
 * de verdad del RBAC; si no sos admin la mutacion responde 403 y el
 * redirect muestra flash_code.
 */

interface Params {
  readonly uid: string;
}
interface SearchParams {
  readonly flash?: string;
  readonly flash_code?: string;
}

export default async function EditarUsuarioPage({
  params,
  searchParams,
}: {
  readonly params: Promise<Params>;
  readonly searchParams?: Promise<SearchParams>;
}) {
  const { uid } = await params;
  const sp = (await searchParams) ?? {};
  const token = await getAuthToken();

  const res = await fetchApi<User>(`/usuarios/${encodeURIComponent(uid)}`, {
    token,
  });
  if (!res.ok) {
    return (
      <ErrorPanel
        title="Editar usuario"
        status={res.error.status}
        error={res.error.error}
        code={res.error.code}
      />
    );
  }
  const u = res.data;

  return (
    <section
      data-testid="usuarios-editar-page"
      style={{ padding: '2rem', maxWidth: 640, margin: '0 auto' }}
    >
      <nav aria-label="Breadcrumb" style={{ fontSize: 12, marginBottom: '0.5rem' }}>
        <Link href="/admin" style={{ color: '#2563eb' }}>
          Admin
        </Link>
        {' · '}
        <Link href="/admin/usuarios" style={{ color: '#2563eb' }}>
          Usuarios
        </Link>
        {' · '}
        <Link
          href={`/usuarios/${encodeURIComponent(uid)}`}
          style={{ color: '#2563eb' }}
        >
          {uid.slice(0, 20)}
        </Link>
        {' · '}
        <span style={{ color: '#6b7280' }}>Editar</span>
      </nav>

      <h1>Editar usuario</h1>
      <p style={{ color: '#666', fontSize: 13 }}>
        UID: <code data-testid="usuarios-editar-uid">{u.uid}</code>
      </p>

      {sp.flash === 'error' && (
        <Alert variant="error">
          Error:{' '}
          <code data-testid="usuarios-editar-error">{sp.flash_code ?? 'desconocido'}</code>
        </Alert>
      )}

      <form
        action={updateUsuarioAction}
        data-testid="usuarios-editar-form"
        style={{ display: 'grid', gap: '0.75rem', marginTop: '1rem' }}
      >
        <input type="hidden" name="uid" value={u.uid} />
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 13 }}>
          Email
          <input
            type="email"
            name="email"
            defaultValue={u.email ?? ''}
            data-testid="usuarios-editar-email"
            style={{ padding: '0.3rem 0.5rem', border: '1px solid #e5e7eb', borderRadius: 4 }}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 13 }}>
          Nombre visible
          <input
            name="displayName"
            maxLength={128}
            defaultValue={u.displayName ?? ''}
            data-testid="usuarios-editar-displayname"
            style={{ padding: '0.3rem 0.5rem', border: '1px solid #e5e7eb', borderRadius: 4 }}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 13 }}>
          Rol
          <select
            name="role"
            defaultValue={u.role}
            data-testid="usuarios-editar-role"
            style={{ padding: '0.3rem 0.5rem', border: '1px solid #e5e7eb', borderRadius: 4 }}
          >
            <option value="admin">admin</option>
            <option value="reader">reader</option>
            <option value="vendedor">vendedor</option>
            <option value="vde">vde</option>
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 13 }}>
          Vendor key
          <input
            name="vendorKey"
            maxLength={64}
            defaultValue={u.vendorKey ?? ''}
            data-testid="usuarios-editar-vendorkey"
            style={{ padding: '0.3rem 0.5rem', border: '1px solid #e5e7eb', borderRadius: 4 }}
          />
        </label>
        <label style={{ fontSize: 13, display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <input
            type="checkbox"
            name="active"
            value="true"
            defaultChecked={u.active}
            data-testid="usuarios-editar-active"
          />
          Activo
        </label>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button
            type="submit"
            data-testid="usuarios-editar-submit"
            style={{
              padding: '0.5rem 1rem',
              background: '#111827',
              color: 'white',
              border: 0,
              borderRadius: 4,
              fontWeight: 500,
            }}
          >
            Guardar
          </button>
          <Link
            href={`/usuarios/${encodeURIComponent(uid)}`}
            style={{ padding: '0.5rem 1rem', textDecoration: 'none', color: '#444' }}
          >
            Cancelar
          </Link>
        </div>
      </form>

      {/* Soft delete separado del form principal */}
      <section
        aria-label="Zona peligrosa"
        style={{
          marginTop: '2rem',
          padding: '1rem',
          border: '1px solid #dc2626',
          borderRadius: 4,
        }}
      >
        <h2 style={{ fontSize: 14, color: '#dc2626', margin: '0 0 0.5rem' }}>
          Desactivar
        </h2>
        <p style={{ fontSize: 12, color: '#555', margin: '0 0 0.75rem' }}>
          Soft delete: marca el usuario como <code>active=false</code>.
          Conserva la fila para historial.
        </p>
        <form action={deactivateUsuarioAction}>
          <input type="hidden" name="uid" value={u.uid} />
          <button
            type="submit"
            data-testid="usuarios-desactivar-submit"
            disabled={!u.active}
            style={{
              padding: '0.4rem 0.8rem',
              background: u.active ? '#dc2626' : '#aaa',
              color: 'white',
              border: 0,
              borderRadius: 4,
              fontSize: 12,
              cursor: u.active ? 'pointer' : 'not-allowed',
            }}
          >
            {u.active ? 'Desactivar' : 'Ya inactivo'}
          </button>
        </form>
      </section>
    </section>
  );
}
