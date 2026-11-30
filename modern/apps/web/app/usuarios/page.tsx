import Link from 'next/link';
import { fetchApi } from '../../lib/api-client';
import type { UserListResponse } from '@shimano/shared';

/**
 * R14 §10 Bloque A — Pagina /usuarios (Server Component).
 *
 * Solo admin puede listar usuarios (gate server-side + check de API).
 * Sin token, el API responde 401 y la pagina muestra un estado vacio
 * con instruccion para autenticarse. En prod, el token se levanta de
 * la cookie HttpOnly.
 */
export default async function UsuariosPage() {
  const result = await fetchApi<UserListResponse>('/usuarios?limit=100');
  if (!result.ok) {
    return (
      <section style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}>
        <h1>Usuarios</h1>
        <p role="alert" style={{ color: '#a00' }}>
          No se pudo cargar el listado ({result.error.error}
          {result.error.status > 0 ? ` · HTTP ${result.error.status}` : ''}).
        </p>
        <p>
          Solo usuarios con rol <strong>admin</strong> pueden acceder a esta
          seccion. Logueate con una cuenta admin y volve a cargar.
        </p>
      </section>
    );
  }

  return (
    <section style={{ padding: '2rem', maxWidth: 960, margin: '0 auto' }}>
      <h1>Usuarios</h1>
      <p>
        Total: <strong>{result.data.total}</strong>
      </p>
      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '1rem' }}>
        <thead>
          <tr style={{ borderBottom: '2px solid #333' }}>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>UID</th>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Nombre</th>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Email</th>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Rol</th>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Vendedor</th>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Activo</th>
          </tr>
        </thead>
        <tbody>
          {result.data.data.map((u) => (
            <tr key={u.uid} style={{ borderBottom: '1px solid #ddd' }}>
              <td style={{ padding: '0.5rem', fontFamily: 'monospace' }}>
                <Link href={`/usuarios/${u.uid}`}>{u.uid}</Link>
              </td>
              <td style={{ padding: '0.5rem' }}>{u.displayName ?? '—'}</td>
              <td style={{ padding: '0.5rem' }}>{u.email ?? '—'}</td>
              <td style={{ padding: '0.5rem' }}>{u.role}</td>
              <td style={{ padding: '0.5rem' }}>{u.vendorKey ?? '—'}</td>
              <td style={{ padding: '0.5rem' }}>{u.active ? 'Sí' : 'No'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
