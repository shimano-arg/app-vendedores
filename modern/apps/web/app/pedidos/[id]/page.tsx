import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Pedido, AsigRecord, BackorderRecord } from '@shimano/shared';
import { fetchApi } from '../../../lib/api-client';
import { getAuthToken } from '../../../lib/auth-token';
import { Alert, Empty, ErrorPanel } from '../../components/Feedback';
import { confirmPedidoAction, cancelPedidoAction } from '../actions';

/**
 * R17 Frente B — Pantalla /pedidos/[id] (detalle + transiciones).
 *
 * Muestra: header pedido, lineas, ASIG asociadas, BOs asociados.
 * Transiciones: confirmar (POST /tx/pedidos/:id/confirm), cancelar (DELETE).
 *
 * El backend valida vendor scope (403 si no corresponde). Aqui solo
 * renderizamos los botones si el state lo permite y mostramos el
 * resultado por flash de search params.
 */

interface PageParams {
  readonly id: string;
}
interface PageSearch {
  readonly flash?: string;
  readonly flash_code?: string;
}

interface AsigListResponse {
  readonly data: readonly AsigRecord[];
  readonly total: number;
}
interface BoListResponse {
  readonly data: readonly BackorderRecord[];
  readonly total: number;
}

export default async function PedidoDetailPage({
  params,
  searchParams,
}: {
  readonly params: Promise<PageParams>;
  readonly searchParams?: Promise<PageSearch>;
}) {
  const { id } = await params;
  const sp = (await searchParams) ?? {};
  const token = await getAuthToken();

  const pedidoResult = await fetchApi<Pedido>(`/tx/pedidos/${encodeURIComponent(id)}`, { token });
  if (!pedidoResult.ok) {
    return (
      <ErrorPanel
        title={`Pedido ${id}`}
        status={pedidoResult.error.status}
        error={pedidoResult.error.error}
        code={pedidoResult.error.code}
      />
    );
  }
  const pedido = pedidoResult.data;

  // Paralelo: ASIG + BO del pedido. Si fallan, mostramos sin bloquear
  // el detalle principal.
  const [asigResult, boResult] = await Promise.all([
    fetchApi<AsigListResponse>(`/tx/asig/pedido/${encodeURIComponent(id)}`, { token }),
    fetchApi<BoListResponse>(`/tx/backorder/pedido/${encodeURIComponent(id)}`, { token }),
  ]);

  async function confirmSubmit(): Promise<void> {
    'use server';
    const r = await confirmPedidoAction(id);
    if (!r.ok) {
      redirect(`/pedidos/${encodeURIComponent(id)}?flash=${encodeURIComponent(r.error)}&flash_code=${encodeURIComponent(r.code ?? '')}`);
    }
    redirect(`/pedidos?flash=confirmed`);
  }

  async function cancelSubmit(): Promise<void> {
    'use server';
    const r = await cancelPedidoAction(id);
    if (!r.ok) {
      redirect(`/pedidos/${encodeURIComponent(id)}?flash=${encodeURIComponent(r.error)}&flash_code=${encodeURIComponent(r.code ?? '')}`);
    }
    redirect(`/pedidos?flash=cancelled`);
  }

  const canConfirm = pedido.state === 'pending' || pedido.state === 'draft';
  const canCancel = pedido.state !== 'cancelled' && pedido.state !== 'invoiced';

  return (
    <section style={{ padding: '2rem', maxWidth: 1100, margin: '0 auto' }}>
      <nav style={{ fontSize: 13, marginBottom: '0.5rem' }}>
        <Link href="/pedidos">Pedidos</Link> &rarr; <span>{pedido.id}</span>
      </nav>
      <h1 style={{ marginTop: 0 }}>
        Pedido <code>{pedido.id}</code>
      </h1>

      {sp.flash ? (
        <Alert variant="error">
          No se pudo completar la accion: {sp.flash}
          {sp.flash_code ? ` (${sp.flash_code})` : ''}
        </Alert>
      ) : null}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: '1rem',
          marginBottom: '1.5rem',
          padding: '1rem',
          background: '#fafafa',
          borderRadius: 4,
        }}
      >
        <KV label="Estado" value={pedido.state} />
        <KV label="Cliente" value={pedido.clienteId} />
        <KV label="Vendedor" value={pedido.vendedorId} />
        <KV label="Creado" value={new Date(pedido.createdAt).toLocaleString('es-AR')} />
        {pedido.docNum !== undefined ? <KV label="SAP DocNum" value={String(pedido.docNum)} /> : null}
      </div>

      <div style={{ display: 'flex', gap: '0.75rem', marginBottom: '1.5rem' }}>
        {canConfirm ? (
          <form action={confirmSubmit}>
            <button
              type="submit"
              style={{
                padding: '0.5rem 1rem',
                background: '#1a7f37',
                color: '#fff',
                border: 'none',
                borderRadius: 4,
                cursor: 'pointer',
              }}
            >
              Confirmar
            </button>
          </form>
        ) : null}
        {canCancel ? (
          <form action={cancelSubmit}>
            <button
              type="submit"
              style={{
                padding: '0.5rem 1rem',
                background: '#a00',
                color: '#fff',
                border: 'none',
                borderRadius: 4,
                cursor: 'pointer',
              }}
            >
              Cancelar
            </button>
          </form>
        ) : null}
      </div>

      <h2>Lineas ({pedido.lineas.length})</h2>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ borderBottom: '2px solid #333' }}>
              <th style={{ textAlign: 'left', padding: '0.5rem' }}>SKU</th>
              <th style={{ textAlign: 'right', padding: '0.5rem' }}>Cant.</th>
              <th style={{ textAlign: 'right', padding: '0.5rem' }}>P. unit</th>
              <th style={{ textAlign: 'right', padding: '0.5rem' }}>Subtotal</th>
              <th style={{ textAlign: 'left', padding: '0.5rem' }}>Origen</th>
            </tr>
          </thead>
          <tbody>
            {pedido.lineas.map((l, idx) => (
              <tr key={`${l.sku}-${idx}`} style={{ borderBottom: '1px solid #ddd' }}>
                <td style={{ padding: '0.5rem', fontFamily: 'monospace', fontSize: 12 }}>{l.sku}</td>
                <td style={{ padding: '0.5rem', textAlign: 'right' }}>{l.cantidad}</td>
                <td style={{ padding: '0.5rem', textAlign: 'right' }}>
                  $ {l.precioUnitario.toLocaleString('es-AR')}
                </td>
                <td style={{ padding: '0.5rem', textAlign: 'right' }}>
                  $ {(l.precioUnitario * l.cantidad).toLocaleString('es-AR')}
                </td>
                <td style={{ padding: '0.5rem' }}>{l.origen ?? 'app'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 style={{ marginTop: '2rem' }}>Stock Asignado (ASIG)</h2>
      {asigResult.ok ? (
        asigResult.data.data.length === 0 ? (
          <Empty>Sin ASIG para este pedido.</Empty>
        ) : (
          <ul style={{ paddingLeft: '1.25rem' }}>
            {asigResult.data.data.map((a) => (
              <li key={a.id}>
                <code>{a.sku}</code> &mdash; dep {a.deposito} &mdash; asignado {a.qtyAsignada} /
                entregado {a.qtyEntregada}
                {a.releasedAt ? ' (released)' : ''}
              </li>
            ))}
          </ul>
        )
      ) : (
        <Alert variant="warning">No se pudo cargar ASIG ({asigResult.error.error}).</Alert>
      )}

      <h2 style={{ marginTop: '2rem' }}>Backorders</h2>
      {boResult.ok ? (
        boResult.data.data.length === 0 ? (
          <Empty>Sin backorders.</Empty>
        ) : (
          <ul style={{ paddingLeft: '1.25rem' }}>
            {boResult.data.data.map((b) => (
              <li key={b.id}>
                <code>{b.sku}</code> &mdash; pendiente {b.qtyPendiente} / cumplido {b.qtyCumplida}
                {b.resolvedAt ? ' (resuelto)' : ''}
              </li>
            ))}
          </ul>
        )
      ) : (
        <Alert variant="warning">No se pudo cargar BO ({boResult.error.error}).</Alert>
      )}
    </section>
  );
}

function KV({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div>
      <div style={{ fontSize: 11, color: '#666', textTransform: 'uppercase' }}>{label}</div>
      <div style={{ fontWeight: 600 }}>{value}</div>
    </div>
  );
}
