import { fetchApi } from '../../lib/api-client';
import type { PermissionListResponse } from '@shimano/shared';

/**
 * R14 §10 Bloque A — Pagina /permisos (Server Component).
 *
 * Catalogo de permisos (read-only). Cualquier usuario autenticado
 * puede leerlo. Los admins podran editar en bloques posteriores.
 */
export default async function PermisosPage() {
  const result = await fetchApi<PermissionListResponse>('/permisos?limit=200');
  if (!result.ok) {
    return (
      <section style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}>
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
    <section style={{ padding: '2rem', maxWidth: 960, margin: '0 auto' }}>
      <h1>Permisos</h1>
      <p>
        Total: <strong>{result.data.total}</strong> permisos activos.
      </p>
      {[...byResource.entries()].sort().map(([resource, perms]) => (
        <div key={resource} style={{ marginTop: '1.5rem' }}>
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
