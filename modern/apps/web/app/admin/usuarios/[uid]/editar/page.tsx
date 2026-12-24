import Link from 'next/link';
import type { User } from '@shimano/shared';
import {
  updateUsuarioAction,
  deactivateUsuarioAction,
} from '../../actions';
import { getAuthToken } from '../../../../../lib/auth-token';
import { fetchApi } from '../../../../../lib/api-client';
import { Alert, ErrorPanel } from '../../../../components/Feedback';
import {
  Button,
  Card,
  colors,
  radius,
  spacing,
  typography,
} from '../../../../../src/design-system';

/**
 * R24 P5.E — /admin/usuarios/:uid/editar con estilo apple-design.
 *
 * Preserva data-testids: usuarios-editar-page, usuarios-editar-uid,
 * usuarios-editar-form, usuarios-editar-email/displayname/role/vendorkey/
 * active/submit/error, usuarios-desactivar-submit.
 */

interface Params {
  readonly uid: string;
}
interface SearchParams {
  readonly flash?: string;
  readonly flash_code?: string;
}

const labelStyle = {
  display: 'block' as const,
  fontSize: typography.sizes.sm,
  fontWeight: typography.weights.semibold,
  color: colors.textSecondary,
  letterSpacing: typography.letterSpacing.wide,
  textTransform: 'uppercase' as const,
  marginBottom: spacing.md,
};
const inputStyle = {
  width: '100%',
  padding: '9px 12px',
  border: `1px solid ${colors.borderLight}`,
  borderRadius: radius.sm,
  fontSize: typography.sizes.base,
  fontFamily: typography.fontFamily,
  background: colors.card,
  color: colors.text,
  minHeight: 40,
  boxSizing: 'border-box' as const,
};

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
      style={{
        padding: `${spacing['3xl']} ${spacing.xl}`,
        maxWidth: 720,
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
        <Link href="/admin" style={{ color: colors.primary, textDecoration: 'none' }}>
          Admin
        </Link>
        {' · '}
        <Link
          href="/admin/usuarios"
          style={{ color: colors.primary, textDecoration: 'none' }}
        >
          Usuarios
        </Link>
        {' · '}
        <Link
          href={`/usuarios/${encodeURIComponent(uid)}`}
          style={{ color: colors.primary, textDecoration: 'none' }}
        >
          {uid.slice(0, 20)}
        </Link>
        {' · '}
        <span>Editar</span>
      </nav>

      <h1
        style={{
          margin: 0,
          fontSize: typography.sizes.xl,
          fontWeight: typography.weights.bold,
          color: colors.text,
          letterSpacing: typography.letterSpacing.tight,
        }}
      >
        Editar usuario
      </h1>
      <p
        style={{
          margin: `${spacing.base} 0 ${spacing.xl}`,
          fontSize: typography.sizes.sm,
          color: colors.textSecondary,
        }}
      >
        UID:{' '}
        <code
          data-testid="usuarios-editar-uid"
          style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}
        >
          {u.uid}
        </code>
      </p>

      {sp.flash === 'error' && (
        <Alert variant="error">
          Error:{' '}
          <code data-testid="usuarios-editar-error">{sp.flash_code ?? 'desconocido'}</code>
        </Alert>
      )}

      <Card title="Datos del usuario">
        <form
          action={updateUsuarioAction}
          data-testid="usuarios-editar-form"
          style={{ display: 'grid', gap: spacing.lg }}
        >
          <input type="hidden" name="uid" value={u.uid} />

          <div>
            <label htmlFor="edit-email" style={labelStyle}>
              Email
            </label>
            <input
              id="edit-email"
              type="email"
              name="email"
              defaultValue={u.email ?? ''}
              data-testid="usuarios-editar-email"
              style={inputStyle}
            />
          </div>

          <div>
            <label htmlFor="edit-displayname" style={labelStyle}>
              Nombre visible
            </label>
            <input
              id="edit-displayname"
              name="displayName"
              maxLength={128}
              defaultValue={u.displayName ?? ''}
              data-testid="usuarios-editar-displayname"
              style={inputStyle}
            />
          </div>

          <div>
            <label htmlFor="edit-role" style={labelStyle}>
              Rol
            </label>
            <select
              id="edit-role"
              name="role"
              defaultValue={u.role}
              data-testid="usuarios-editar-role"
              style={inputStyle}
            >
              <option value="admin">admin</option>
              <option value="reader">reader</option>
              <option value="vendedor">vendedor</option>
              <option value="vde">vde</option>
            </select>
          </div>

          <div>
            <label htmlFor="edit-vendorkey" style={labelStyle}>
              Vendor key
            </label>
            <input
              id="edit-vendorkey"
              name="vendorKey"
              maxLength={64}
              defaultValue={u.vendorKey ?? ''}
              data-testid="usuarios-editar-vendorkey"
              style={inputStyle}
            />
          </div>

          <label
            style={{
              fontSize: typography.sizes.base,
              color: colors.text,
              display: 'flex',
              gap: spacing.base,
              alignItems: 'center',
            }}
          >
            <input
              type="checkbox"
              name="active"
              value="true"
              defaultChecked={u.active}
              data-testid="usuarios-editar-active"
            />
            Activo
          </label>

          <div style={{ display: 'flex', gap: spacing.base, marginTop: spacing.base }}>
            <Button
              type="submit"
              variant="primary"
              size="md"
              data-testid="usuarios-editar-submit"
            >
              Guardar cambios
            </Button>
            <Link
              href={`/usuarios/${encodeURIComponent(uid)}`}
              style={{
                padding: '9px 18px',
                textDecoration: 'none',
                color: colors.text,
                fontSize: typography.sizes.base,
                alignSelf: 'center',
              }}
            >
              Cancelar
            </Link>
          </div>
        </form>
      </Card>

      {/* Soft delete separado del form principal. */}
      <Card
        title="Zona peligrosa"
        style={{
          marginTop: spacing['2xl'],
          borderColor: colors.danger,
        }}
      >
        <p style={{ margin: 0, fontSize: typography.sizes.base, color: colors.textSecondary }}>
          Soft delete: marca el usuario como <code>active=false</code>. Conserva
          la fila para historial.
        </p>
        <form action={deactivateUsuarioAction} style={{ marginTop: spacing.lg }}>
          <input type="hidden" name="uid" value={u.uid} />
          <Button
            type="submit"
            variant="destructive"
            size="md"
            data-testid="usuarios-desactivar-submit"
            disabled={!u.active}
            style={!u.active ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}
          >
            {u.active ? 'Desactivar usuario' : 'Ya inactivo'}
          </Button>
        </form>
      </Card>
    </section>
  );
}
