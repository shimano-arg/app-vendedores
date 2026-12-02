import Link from 'next/link';
import { fetchApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import type { UserListResponse } from '@shimano/shared';

/**
 * R14 §10 Bloque A — Pagina /usuarios (Server Component).
 *
 * R24 P1.A-i (2026-12-02): la pagina ahora propaga el token Bearer
 * desde la cookie sv_token (igual que /admin/*), soporta busqueda por
 * `?q=` + `?limit=`+`?offset=` paginado y expone links de alta/edicion
 * bajo /admin/usuarios para rol admin.
 *
 * Solo admin puede listar usuarios (gate server-side en /usuarios).
 * Sin token, el API responde 401 y la pagina muestra un estado vacio
 * con instruccion para autenticarse.
 */

interface SearchParams {
  readonly q?: string;
  readonly limit?: string;
  readonly offset?: string;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function clampLimit(raw: string | undefined): number {
  if (!raw) return DEFAULT_LIMIT;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LIMIT;
  return Math.min(n, MAX_LIMIT);
}
function clampOffset(raw: string | undefined): number {
  if (!raw) return 0;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

export default async function UsuariosPage(
  props: {
    readonly searchParams?: Promise<SearchParams>;
  } = {},
) {
  const sp = (await props.searchParams) ?? {};
  const token = await getAuthToken();

  const limit = clampLimit(sp.limit);
  const offset = clampOffset(sp.offset);
  const q = sp.q?.trim();

  const qs = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  if (q) qs.set('q', q);

  const result = await fetchApi<UserListResponse>(`/usuarios?${qs.toString()}`, {
    token,
  });
  if (!result.ok) {
    return (
      <section
        data-testid="usuarios-error"
        style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}
      >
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

  const total = result.data.total;
  const showingTo = Math.min(offset + limit, total);
  const prevOffset = Math.max(0, offset - limit);
  const nextOffset = offset + limit;
  const hasPrev = offset > 0;
  const hasNext = nextOffset < total;

  const paramsForPage = (newOffset: number): string => {
    const u = new URLSearchParams();
    if (q) u.set('q', q);
    u.set('limit', String(limit));
    u.set('offset', String(newOffset));
    return `/usuarios?${u.toString()}`;
  };

  return (
    <section
      data-testid="usuarios-page"
      style={{ padding: '2rem', maxWidth: 960, margin: '0 auto' }}
    >
      <header style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
        <h1 style={{ margin: 0 }}>Usuarios</h1>
        <Link
          href="/admin/usuarios/nuevo"
          data-testid="usuarios-nuevo"
          style={{
            padding: '0.4rem 0.8rem',
            background: '#111827',
            color: 'white',
            borderRadius: 4,
            textDecoration: 'none',
            fontSize: 13,
          }}
        >
          Nuevo
        </Link>
      </header>

      <p>
        Total: <strong data-testid="usuarios-total">{total}</strong> · mostrando{' '}
        {total === 0 ? 0 : offset + 1}-{showingTo}
      </p>

      {/* Busqueda y paginacion (GET, progressive enhancement) */}
      <form
        method="get"
        aria-label="Buscar usuarios"
        style={{ display: 'flex', gap: '0.5rem', alignItems: 'end' }}
      >
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 12 }}>
          Buscar
          <input
            type="text"
            name="q"
            defaultValue={q ?? ''}
            placeholder="UID, email o nombre"
            data-testid="usuarios-buscar"
            style={{ padding: '0.3rem 0.5rem', border: '1px solid #e5e7eb', borderRadius: 4, minWidth: 220 }}
          />
        </label>
        <input type="hidden" name="limit" value={String(limit)} />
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
          Buscar
        </button>
      </form>

      <table
        data-testid="usuarios-tabla"
        style={{ width: '100%', borderCollapse: 'collapse', marginTop: '1rem' }}
      >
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
            <tr
              key={u.uid}
              data-testid={`usuarios-row-${u.uid}`}
              style={{ borderBottom: '1px solid #ddd' }}
            >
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
          {result.data.data.length === 0 && (
            <tr>
              <td colSpan={6} style={{ padding: '0.5rem', fontStyle: 'italic', color: '#666' }}>
                Sin resultados.
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {/* Paginacion */}
      {(hasPrev || hasNext) && (
        <nav
          aria-label="Paginacion"
          style={{ display: 'flex', gap: '0.5rem', marginTop: '1rem', fontSize: 13 }}
        >
          {hasPrev ? (
            <Link href={paramsForPage(prevOffset)} data-testid="usuarios-prev">
              ← Anterior
            </Link>
          ) : (
            <span style={{ color: '#aaa' }}>← Anterior</span>
          )}
          {hasNext ? (
            <Link href={paramsForPage(nextOffset)} data-testid="usuarios-next">
              Siguiente →
            </Link>
          ) : (
            <span style={{ color: '#aaa' }}>Siguiente →</span>
          )}
        </nav>
      )}
    </section>
  );
}
