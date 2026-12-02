import { fetchApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import type { PermissionListResponse, Resource } from '@shimano/shared';

/**
 * R14 §10 Bloque A — Pagina /permisos (Server Component).
 *
 * R24 P1.A-i (2026-12-02): el gap detectado era que esta pagina NO
 * propagaba el token Bearer al API, por lo que el gate requireAuth
 * respondia 401 aun con cookie presente. Ahora leemos sv_token via
 * getAuthToken() (igual que /admin/*) y agregamos filtro opcional
 * `?recurso=xxx` + search box, consistente con el resto de los
 * listados admin.
 *
 * Catalogo de permisos (read-only). Cualquier usuario autenticado
 * puede leerlo (requireAuth sin requireRole en el endpoint).
 */

interface SearchParams {
  readonly recurso?: string;
}

const RESOURCES: readonly Resource[] = [
  'catalog',
  'productos',
  'clientes',
  'vendedores',
  'usuarios',
  'permisos',
  'pedidos',
];

export default async function PermisosPage(
  props: {
    readonly searchParams?: Promise<SearchParams>;
  } = {},
) {
  const sp = (await props.searchParams) ?? {};
  const token = await getAuthToken();

  const qs = new URLSearchParams({ limit: '200' });
  if (sp.recurso && RESOURCES.includes(sp.recurso as Resource)) {
    qs.set('resource', sp.recurso);
  }

  const result = await fetchApi<PermissionListResponse>(
    `/permisos?${qs.toString()}`,
    { token },
  );
  if (!result.ok) {
    return (
      <section
        data-testid="permisos-error"
        style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}
      >
        <h1>Permisos</h1>
        <p role="alert" style={{ color: '#a00' }}>
          No se pudo cargar el catalogo ({result.error.error}
          {result.error.status > 0 ? ` · HTTP ${result.error.status}` : ''}).
        </p>
        <p>Es probable que falte autenticacion. Logueate y volve a cargar.</p>
      </section>
    );
  }

  // Agrupamos por recurso para visualizacion compacta.
  const byResource = new Map<string, typeof result.data.data>();
  for (const p of result.data.data) {
    const arr = byResource.get(p.resource) ?? [];
    arr.push(p);
    byResource.set(p.resource, arr);
  }

  return (
    <section
      data-testid="permisos-page"
      style={{ padding: '2rem', maxWidth: 960, margin: '0 auto' }}
    >
      <h1>Permisos</h1>
      <p>
        Total: <strong data-testid="permisos-total">{result.data.total}</strong>{' '}
        permisos activos.
      </p>

      {/* Filtro por recurso (GET-based, sin JS requerido) */}
      <form
        method="get"
        aria-label="Filtrar permisos"
        style={{ display: 'flex', gap: '0.5rem', alignItems: 'end', marginTop: '0.5rem' }}
      >
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 12 }}>
          Recurso
          <select
            name="recurso"
            defaultValue={sp.recurso ?? ''}
            data-testid="permisos-filtro-recurso"
            style={{ padding: '0.25rem 0.5rem', border: '1px solid #e5e7eb', borderRadius: 4 }}
          >
            <option value="">(todos)</option>
            {RESOURCES.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          style={{
            padding: '0.4rem 0.8rem',
            background: '#111827',
            color: 'white',
            border: 0,
            borderRadius: 4,
            fontWeight: 500,
          }}
        >
          Filtrar
        </button>
      </form>

      {[...byResource.entries()].sort().map(([resource, perms]) => (
        <div
          key={resource}
          data-testid={`permisos-grupo-${resource}`}
          style={{ marginTop: '1.5rem' }}
        >
          <h2 style={{ textTransform: 'capitalize' }}>{resource}</h2>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ borderBottom: '2px solid #333' }}>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}>Rol</th>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}>Accion</th>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}>Scoped</th>
              </tr>
            </thead>
            <tbody>
              {perms
                .slice()
                .sort((a, b) => (a.role + a.action).localeCompare(b.role + b.action))
                .map((p) => (
                  <tr key={p.id} style={{ borderBottom: '1px solid #eee' }}>
                    <td style={{ padding: '0.5rem' }}>{p.role}</td>
                    <td style={{ padding: '0.5rem' }}>{p.action}</td>
                    <td style={{ padding: '0.5rem' }}>
                      {p.vendorScoped ? 'vendor-scoped' : 'global'}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ))}
    </section>
  );
}
