import { redirect } from 'next/navigation';
import Link from 'next/link';
import type { AsigRecord, Pedido } from '@shimano/shared';
import { fetchApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import { Alert, Empty, ErrorPanel } from '../components/Feedback';
import { assignAsigAction, releaseAsigAction } from './actions';

/**
 * R17 Frente B — Pantalla /stock-asignado.
 *
 * Lista ASIG por pedido (filtro ?pedidoId=...) + form para asignar y
 * boton por fila para release. Admin-only server-side (403 si otro rol).
 *
 * NO se implementa FIFO en frontend (delegado al backend). La UI solo
 * carga asignaciones y las muestra; el ref-healing (asig_ref_invalid_sku)
 * sigue viviendo en el pipeline backend.
 */

interface PageSearch {
  readonly pedidoId?: string;
  readonly flash?: string;
  readonly flash_code?: string;
}

interface AsigListResponse {
  readonly data: readonly AsigRecord[];
  readonly total: number;
}
interface PedidoListResponse {
  readonly data: readonly Pedido[];
  readonly total: number;
}

export default async function StockAsignadoPage({
  searchParams,
}: {
  readonly searchParams?: Promise<PageSearch>;
}) {
  const sp = (await searchParams) ?? {};
  const token = await getAuthToken();

  let asigList: readonly AsigRecord[] = [];
  let asigErr: { status: number; error: string; code?: string } | null = null;

  if (sp.pedidoId) {
    const r = await fetchApi<AsigListResponse>(
      `/tx/asig/pedido/${encodeURIComponent(sp.pedidoId)}`,
      { token },
    );
    if (r.ok) asigList = r.data.data;
    else asigErr = r.error;
  }

  const pedidosResult = await fetchApi<PedidoListResponse>('/tx/pedidos', { token });

  if (!pedidosResult.ok) {
    return (
      <ErrorPanel
        title="Stock Asignado"
        status={pedidosResult.error.status}
        error={pedidosResult.error.error}
        code={pedidosResult.error.code}
      />
    );
  }

  async function assignSubmit(formData: FormData): Promise<void> {
    'use server';
    const result = await assignAsigAction(null, formData);
    if (!result.ok) {
      redirect(
        `/stock-asignado?flash=${encodeURIComponent(result.error)}&flash_code=${encodeURIComponent(result.code ?? '')}`,
      );
    }
    redirect(`/stock-asignado?pedidoId=${encodeURIComponent(result.data.pedidoId)}&flash=assigned`);
  }

  async function releaseSubmit(formData: FormData): Promise<void> {
    'use server';
    const asigId = (formData.get('asigId') ?? '').toString();
    const pedidoId = (formData.get('pedidoId') ?? '').toString();
    const r = await releaseAsigAction(asigId);
    if (!r.ok) {
      redirect(
        `/stock-asignado?pedidoId=${encodeURIComponent(pedidoId)}&flash=${encodeURIComponent(r.error)}`,
      );
    }
    redirect(`/stock-asignado?pedidoId=${encodeURIComponent(pedidoId)}&flash=released`);
  }

  return (
    <section style={{ padding: '2rem', maxWidth: 1100, margin: '0 auto' }}>
      <h1>Stock Asignado (ASIG)</h1>
      <p style={{ color: '#555' }}>
        Admin-only. El backend aplica FIFO sobre el stock libre del deposito.
      </p>

      {sp.flash === 'assigned' ? <Alert variant="success">ASIG creada.</Alert> : null}
      {sp.flash === 'released' ? <Alert variant="info">ASIG liberada.</Alert> : null}
      {sp.flash && sp.flash !== 'assigned' && sp.flash !== 'released' ? (
        <Alert variant="error">
          Error: {sp.flash}
          {sp.flash_code ? ` (${sp.flash_code})` : ''}
        </Alert>
      ) : null}

      <details open style={{ marginBottom: '1rem' }}>
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Asignar manualmente</summary>
        <form
          action={assignSubmit}
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: '0.75rem',
            marginTop: '0.75rem',
            padding: '1rem',
            background: '#fafafa',
            borderRadius: 4,
          }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            Pedido
            <select name="pedidoId" required style={{ padding: '0.4rem' }}>
              <option value="">-- elegir --</option>
              {pedidosResult.data.data.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id} ({p.clienteId})
                </option>
              ))}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            Linea ID
            <input
              name="pedidoLineaId"
              type="text"
              required
              minLength={1}
              maxLength={64}
              placeholder="linea-123"
              style={{ padding: '0.4rem' }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            SKU
            <input
              name="sku"
              type="text"
              required
              pattern="^[A-Z0-9\-]{3,32}$"
              placeholder="SKU-001"
              style={{ padding: '0.4rem', textTransform: 'uppercase' }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            Deposito
            <input
              name="deposito"
              type="text"
              defaultValue="11"
              maxLength={32}
              style={{ padding: '0.4rem' }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            Cantidad
            <input
              name="qty"
              type="number"
              min={1}
              step={1}
              required
              style={{ padding: '0.4rem' }}
            />
          </label>
          <div style={{ display: 'flex', alignItems: 'flex-end' }}>
            <button
              type="submit"
              style={{
                padding: '0.5rem 1rem',
                background: '#111',
                color: '#fff',
                border: 'none',
                borderRadius: 4,
                cursor: 'pointer',
              }}
            >
              Asignar
            </button>
          </div>
        </form>
      </details>

      <form method="GET" action="/stock-asignado" style={{ marginTop: '1rem' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, maxWidth: 320 }}>
          Ver ASIG del pedido
          <input
            name="pedidoId"
            type="text"
            defaultValue={sp.pedidoId ?? ''}
            placeholder="pedido-123"
            style={{ padding: '0.4rem' }}
          />
        </label>
      </form>

      {sp.pedidoId ? (
        <>
          <h2 style={{ marginTop: '1.5rem' }}>
            ASIG de <code>{sp.pedidoId}</code>
          </h2>
          {asigErr ? (
            <Alert variant="error">
              No se pudo cargar ASIG: {asigErr.error}
              {asigErr.status > 0 ? ` (HTTP ${asigErr.status})` : ''}
            </Alert>
          ) : asigList.length === 0 ? (
            <Empty>Sin ASIG para este pedido.</Empty>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '0.5rem' }}>
                <thead>
                  <tr style={{ borderBottom: '2px solid #333' }}>
                    <th style={{ textAlign: 'left', padding: '0.5rem' }}>ID</th>
                    <th style={{ textAlign: 'left', padding: '0.5rem' }}>SKU</th>
                    <th style={{ textAlign: 'left', padding: '0.5rem' }}>Dep.</th>
                    <th style={{ textAlign: 'right', padding: '0.5rem' }}>Asign.</th>
                    <th style={{ textAlign: 'right', padding: '0.5rem' }}>Entreg.</th>
                    <th style={{ textAlign: 'left', padding: '0.5rem' }}>Asignado</th>
                    <th style={{ textAlign: 'left', padding: '0.5rem' }}></th>
                  </tr>
                </thead>
                <tbody>
                  {asigList.map((a) => (
                    <tr key={a.id} style={{ borderBottom: '1px solid #ddd' }}>
                      <td style={{ padding: '0.5rem', fontFamily: 'monospace', fontSize: 11 }}>
                        {a.id}
                      </td>
                      <td style={{ padding: '0.5rem', fontFamily: 'monospace' }}>{a.sku}</td>
                      <td style={{ padding: '0.5rem' }}>{a.deposito}</td>
                      <td style={{ padding: '0.5rem', textAlign: 'right' }}>{a.qtyAsignada}</td>
                      <td style={{ padding: '0.5rem', textAlign: 'right' }}>{a.qtyEntregada}</td>
                      <td style={{ padding: '0.5rem', fontSize: 12 }}>
                        {new Date(a.assignedAt).toLocaleString('es-AR')}
                      </td>
                      <td style={{ padding: '0.5rem' }}>
                        {a.releasedAt ? (
                          <span style={{ fontSize: 12, color: '#666' }}>released</span>
                        ) : (
                          <form action={releaseSubmit}>
                            <input type="hidden" name="asigId" value={a.id} />
                            <input type="hidden" name="pedidoId" value={sp.pedidoId ?? ''} />
                            <button
                              type="submit"
                              style={{
                                padding: '0.3rem 0.6rem',
                                background: '#a00',
                                color: '#fff',
                                border: 'none',
                                borderRadius: 4,
                                cursor: 'pointer',
                                fontSize: 12,
                              }}
                            >
                              Liberar
                            </button>
                          </form>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p style={{ marginTop: '1rem' }}>
            <Link href={`/pedidos/${encodeURIComponent(sp.pedidoId)}`}>Ver pedido</Link>
          </p>
        </>
      ) : (
        <p style={{ marginTop: '1.5rem', color: '#555' }}>
          Ingresa un pedido en el buscador para ver sus ASIG.
        </p>
      )}
    </section>
  );
}
