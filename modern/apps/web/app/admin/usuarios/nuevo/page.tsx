import Link from 'next/link';
import { createUsuarioAction } from '../actions';
import { getAuthToken } from '../../../../lib/auth-token';
import { fetchApi } from '../../../../lib/api-client';
import { Alert, ErrorPanel } from '../../../components/Feedback';
import {
  Button,
  Card,
  colors,
  radius,
  spacing,
  typography,
} from '../../../../src/design-system';

/**
 * R24 P5.E — /admin/usuarios/nuevo con estilo apple-design.
 *
 * Form admin-only. Preserva data-testids: usuarios-nuevo-page,
 * usuarios-nuevo-form, usuarios-nuevo-uid/email/displayname/role/vendorkey/
 * active/submit/error.
 *
 * Gating por probe GET /usuarios?limit=1 + RBAC server-side en el API.
 */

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
        <span>Nuevo</span>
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
        Nuevo usuario
      </h1>
      <p
        style={{
          margin: `${spacing.base} 0 ${spacing.xl}`,
          fontSize: typography.sizes.base,
          color: colors.textSecondary,
        }}
      >
        Rol vendor/vde requiere <code>vendorKey</code>. Admin no debe tener
        vendorKey.
      </p>

      {sp.flash === 'error' && (
        <Alert variant="error">
          Error al crear:{' '}
          <code data-testid="usuarios-nuevo-error">{sp.flash_code ?? 'desconocido'}</code>
        </Alert>
      )}

      <Card>
        <form
          action={createUsuarioAction}
          data-testid="usuarios-nuevo-form"
          style={{ display: 'grid', gap: spacing.lg }}
        >
          <div>
            <label htmlFor="new-uid" style={labelStyle}>
              UID *
            </label>
            <input
              id="new-uid"
              name="uid"
              required
              minLength={1}
              maxLength={128}
              data-testid="usuarios-nuevo-uid"
              style={inputStyle}
            />
          </div>

          <div>
            <label htmlFor="new-email" style={labelStyle}>
              Email (opcional)
            </label>
            <input
              id="new-email"
              type="email"
              name="email"
              data-testid="usuarios-nuevo-email"
              style={inputStyle}
            />
          </div>

          <div>
            <label htmlFor="new-displayname" style={labelStyle}>
              Nombre visible (opcional)
            </label>
            <input
              id="new-displayname"
              name="displayName"
              maxLength={128}
              data-testid="usuarios-nuevo-displayname"
              style={inputStyle}
            />
          </div>

          <div>
            <label htmlFor="new-role" style={labelStyle}>
              Rol *
            </label>
            <select
              id="new-role"
              name="role"
              required
              defaultValue="reader"
              data-testid="usuarios-nuevo-role"
              style={inputStyle}
            >
              <option value="admin">admin</option>
              <option value="reader">reader</option>
              <option value="vendedor">vendedor</option>
              <option value="vde">vde</option>
            </select>
          </div>

          <div>
            <label htmlFor="new-vendorkey" style={labelStyle}>
              Vendor key (requerido si role=vendedor/vde)
            </label>
            <input
              id="new-vendorkey"
              name="vendorKey"
              maxLength={64}
              data-testid="usuarios-nuevo-vendorkey"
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
              defaultChecked
              data-testid="usuarios-nuevo-active"
            />
            Activo
          </label>

          <div style={{ display: 'flex', gap: spacing.base, marginTop: spacing.base }}>
            <Button
              type="submit"
              variant="primary"
              size="md"
              data-testid="usuarios-nuevo-submit"
            >
              Crear usuario
            </Button>
            <Link
              href="/admin/usuarios"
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
    </section>
  );
}
