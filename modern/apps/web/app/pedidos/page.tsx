import Link from 'next/link';
import type { Pedido, PedidoStateT } from '@shimano/shared';
import { fetchApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import { Alert, Empty, ErrorPanel } from '../components/Feedback';

/**
 * R17 Frente B — Pantalla /pedidos (Server Component).
 *
 * Lista de pedidos del vendedor logueado (o todos si admin). Filtros via
 * query string ?state=&cliente=&q=. Consume GET /tx/pedidos (Hono).
 *
 * El backend ya filtra por vendorKey del JWT (asserVendorScope), asi que
 * aqui solo pedimos la lista "completa" del scope visible y filtramos en
 * memoria para la UI. Cuando el volumen crezca, extender el endpoint con
 * filtros server-side (query params) en un bloque siguiente.
 */

interface PedidoListResponse {
  readonly data: readonly Pedido[];
  readonly total: number;
}

interface PedidosPageSearch {
  readonly state?: string;
  readonly q?: string;
  readonly cliente?: string;
  readonly flash?: string;
  readonly flash_pedido?: string;
}

const STATE_OPTIONS: readonly PedidoStateT[] = [
  'draft',
  'pending',
  'confirmed',
  'backorder',
  'invoiced',
  'cancelled',
];

function filterPedidos(list: readonly Pedido[], search: PedidosPageSearch): readonly Pedido[] {
  let out = list;
  if (search.state && STATE_OPTIONS.includes(search.state as PedidoStateT)) {
    out = out.filter((p) => p.state === search.state);
  }
  if (search.cliente) {
    const needle = search.cliente.toLowerCase();
    out = out.filter((p) => p.clienteId.toLowerCase().includes(needle));
  }
  if (search.q) {
    const needle = search.q.toLowerCase();
    out = out.filter(
      (p) =>
        p.id.toLowerCase().includes(needle) ||
        p.clienteId.toLowerCase().includes(needle) ||
        p.vendedorId.toLowerCase().includes(needle),
    );
  }
  return out;
}

export default async function PedidosPage({
  searchParams,
}: {
  readonly searchParams?: Promise<PedidosPageSearch>;
}) {
  const sp = (await searchParams) ?? {};
  const token = await getAuthToken();
  const result = await fetchApi<PedidoListResponse>('/tx/pedidos', { token });

  if (!result.ok) {
    return (
      <ErrorPanel
        title="Pedidos"
        status={result.error.status}
        error={result.error.error}
        code={result.error.code}
      />
    );
  }

  const filtered = filterPedidos(result.data.data, sp);

  return (
    <section style={{ padding: '2rem', maxWidth: 1100, margin: '0 auto' }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginBottom: '1rem' }}>
        <h1 style={{ margin: 0 }}>Pedidos</h1>
        <Link
          href="/pedidos/nuevo"
          style={{
            padding: '0.5rem 0.75rem',
            background: '#111',
            color: '#fff',
            textDecoration: 'none',
            borderRadius: 4,
          }}
        >
          + Nuevo pedido
        </Link>
      </header>

      {sp.flash === 'created' ? (
        <Alert variant="success">
          Pedido creado {sp.flash_pedido ? `(id: ${sp.flash_pedido})` : ''}.
        </Alert>
      ) : null}
      {sp.flash === 'confirmed' ? <Alert variant="success">Pedido confirmado.</Alert> : null}
      {sp.flash === 'cancelled' ? <Alert variant="info">Pedido cancelado.</Alert> : null}
      {sp.flash === 'error' ? (
        <Alert variant="error">No se pudo completar la operacion.</Alert>
      ) : null}

      <form
        method="GET"
        action="/pedidos"
        style={{
          display: 'flex',
          gap: '0.5rem',
          flexWrap: 'wrap',
          marginBottom: '1rem',
          alignItems: 'flex-end',
        }}
      >
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 12 }}>
          Estado
          <select name="state" defaultValue={sp.state ?? ''} style={{ padding: '0.4rem' }}>
            <option value="">Todos</option>
            {STATE_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 12 }}>
          Cliente
          <input
            type="text"
            name="cliente"
            defaultValue={sp.cliente ?? ''}
            placeholder="cliente-123"
            style={{ padding: '0.4rem' }}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 12 }}>
          Buscar
          <input
            type="search"
            name="q"
            defaultValue={sp.q ?? ''}
            placeholder="id / vendedor / cliente"
            style={{ padding: '0.4rem' }}
          />
        </label>
        <button type="submit" style={{ padding: '0.5rem 1rem' }}>
          Filtrar
        </button>
        <Link href="/pedidos" style={{ fontSize: 13, color: '#1f6feb' }}>
          Limpiar
        </Link>
      </form>

      <p style={{ color: '#555', fontSize: 13 }}>
        Mostrando <strong>{filtered.length}</strong> de {result.data.total} pedidos.
      </p>

      {filtered.length === 0 ? (
        <Empty>No hay pedidos para los filtros actuales.</Empty>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '1rem' }}>
            <caption className="sv-visually-hidden">Lista de pedidos filtrada</caption>
            <thead>
              <tr style={{ borderBottom: '2px solid #333' }}>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}>ID</th>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}>Cliente</th>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}>Vendedor</th>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}>Estado</th>
                <th style={{ textAlign: 'right', padding: '0.5rem' }}>Lineas</th>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}>Creado</th>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}></th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((p) => (
                <tr key={p.id} style={{ borderBottom: '1px solid #ddd' }}>
                  <td style={{ padding: '0.5rem', fontFamily: 'monospace', fontSize: 12 }}>
                    <Link href={`/pedidos/${encodeURIComponent(p.id)}`}>{p.id}</Link>
                  </td>
                  <td style={{ padding: '0.5rem' }}>{p.clienteId}</td>
                  <td style={{ padding: '0.5rem' }}>{p.vendedorId}</td>
                  <td style={{ padding: '0.5rem' }}>
                    <StateBadge state={p.state} />
                  </td>
                  <td style={{ padding: '0.5rem', textAlign: 'right' }}>{p.lineas.length}</td>
                  <td style={{ padding: '0.5rem', fontSize: 12 }}>
                    {new Date(p.createdAt).toLocaleString('es-AR')}
                  </td>
                  <td style={{ padding: '0.5rem' }}>
                    <Link href={`/pedidos/${encodeURIComponent(p.id)}`} style={{ fontSize: 13 }}>
                      Ver
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function StateBadge({ state }: { readonly state: PedidoStateT }) {
  const palette: Record<PedidoStateT, { bg: string; fg: string }> = {
    draft: { bg: '#eee', fg: '#555' },
    pending: { bg: '#fff3cd', fg: '#8a6d3b' },
    confirmed: { bg: '#e7f6ec', fg: '#1a7f37' },
    backorder: { bg: '#fdecea', fg: '#a00' },
    invoiced: { bg: '#eef5fb', fg: '#1f6feb' },
    cancelled: { bg: '#e0e0e0', fg: '#333' },
  };
  const p = palette[state];
  return (
    <span
      style={{
        padding: '0.15rem 0.5rem',
        borderRadius: 10,
        fontSize: 11,
        background: p.bg,
        color: p.fg,
        fontWeight: 600,
        textTransform: 'uppercase',
      }}
    >
      {state}
    </span>
  );
}
