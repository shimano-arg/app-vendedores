import Link from 'next/link';
import { createUsuarioAction } from '../actions';
import { getAuthToken } from '../../../../lib/auth-token';
import { fetchApi } from '../../../../lib/api-client';
import { Alert, ErrorPanel } from '../../../components/Feedback';

/**
 * R24 P1.A-i (2026-12-02) — Pantalla /admin/usuarios/nuevo.
 *
 * Form admin-only para crear un usuario. Se envia via Server Action
 * (createUsuarioAction) que valida con Zod y llama POST /usuarios.
 *
 * Gating: probamos GET /usuarios?limit=1; si no es admin, 403 y la
 * pagina muestra ErrorPanel. El API siempre revalida requireRole(admin)
 * en el POST independiente de la UI.
 */

interface SearchParams {
  readonly flash?: string;
  readonly flash_code?: string;
}

export default async function NuevoUsuarioPage({
  searchParams,
}: {
  readonly searchParams?: Promise<SearchParams>;
}) {
  const sp = (await searchParams) ?? {};
  const token = await getAuthToken();

  const probe = await fetchApi<unknown>('/usuarios?limit=1', { token });
  if (!probe.ok) {
    return (
      <ErrorPanel
        title="Nuevo usuario"
        status={probe.error.status}
        error={probe.error.error}
        code={probe.error.code}
      />
    );
  }

  return (
    <section
      data-testid="usuarios-nuevo-page"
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
        <span style={{ color: '#6b7280' }}>Nuevo</span>
      </nav>

      <h1>Nuevo usuario</h1>

      {sp.flash === 'error' && (
        <Alert variant="error">
          Error al crear: <code data-testid="usuarios-nuevo-error">{sp.flash_code ?? 'desconocido'}</code>
        </Alert>
      )}

      <form
        action={createUsuarioAction}
        data-testid="usuarios-nuevo-form"
        style={{ display: 'grid', gap: '0.75rem', marginTop: '1rem' }}
      >
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 13 }}>
          UID *
          <input
            name="uid"
            required
            minLength={1}
            maxLength={128}
            data-testid="usuarios-nuevo-uid"
            style={{ padding: '0.3rem 0.5rem', border: '1px solid #e5e7eb', borderRadius: 4 }}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 13 }}>
          Email (opcional)
          <input
            type="email"
            name="email"
            data-testid="usuarios-nuevo-email"
            style={{ padding: '0.3rem 0.5rem', border: '1px solid #e5e7eb', borderRadius: 4 }}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 13 }}>
          Nombre visible (opcional)
          <input
            name="displayName"
            maxLength={128}
            data-testid="usuarios-nuevo-displayname"
            style={{ padding: '0.3rem 0.5rem', border: '1px solid #e5e7eb', borderRadius: 4 }}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 13 }}>
          Rol *
          <select
            name="role"
            required
            defaultValue="reader"
            data-testid="usuarios-nuevo-role"
            style={{ padding: '0.3rem 0.5rem', border: '1px solid #e5e7eb', borderRadius: 4 }}
          >
            <option value="admin">admin</option>
            <option value="reader">reader</option>
            <option value="vendedor">vendedor</option>
            <option value="vde">vde</option>
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 13 }}>
          Vendor key (requerido si role=vendedor/vde)
          <input
            name="vendorKey"
            maxLength={64}
            data-testid="usuarios-nuevo-vendorkey"
            style={{ padding: '0.3rem 0.5rem', border: '1px solid #e5e7eb', borderRadius: 4 }}
          />
        </label>
        <label style={{ fontSize: 13, display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <input
            type="checkbox"
            name="active"
            value="true"
            defaultChecked
            data-testid="usuarios-nuevo-active"
          />
          Activo
        </label>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button
            type="submit"
            data-testid="usuarios-nuevo-submit"
            style={{
              padding: '0.5rem 1rem',
              background: '#111827',
              color: 'white',
              border: 0,
              borderRadius: 4,
              fontWeight: 500,
            }}
          >
            Crear
          </button>
          <Link
            href="/admin/usuarios"
            style={{ padding: '0.5rem 1rem', textDecoration: 'none', color: '#444' }}
          >
            Cancelar
          </Link>
        </div>
      </form>
    </section>
  );
}
