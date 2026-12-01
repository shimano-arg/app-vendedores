import { redirect } from 'next/navigation';
import Link from 'next/link';
import { fetchApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import { Alert, Empty, ErrorPanel } from '../components/Feedback';
import { createWaitlistAction, materializeWaitlistAction } from './actions';
import type { WaitlistItemInput } from '@shimano/shared';

/**
 * R17 Frente B — Pantalla /lista-de-espera.
 *
 * Lista waitlists del scope del vendedor (admin ve todas).
 * Permite crear nuevas (pre-carga, NO reserva stock) y materializar
 * (crea pedido pending que luego hay que confirmar).
 *
 * Regla v974 inviolable: WAITLIST NO COMPROMETE STOCK.
 */

interface Waitlist {
  readonly id: string;
  readonly vendedorId: string;
  readonly clienteId: string;
  readonly items: readonly WaitlistItemInput[];
  readonly notas?: string | null;
  readonly createdAt: string;
  readonly materializedAt: string | null;
  readonly materializedPedidoId: string | null;
}
interface WaitlistListResponse {
  readonly data: readonly Waitlist[];
  readonly total: number;
}

interface PageSearch {
  readonly flash?: string;
  readonly flash_code?: string;
  readonly flash_pedido?: string;
}

export default async function WaitlistPage({
  searchParams,
}: {
  readonly searchParams?: Promise<PageSearch>;
}) {
  const sp = (await searchParams) ?? {};
  const token = await getAuthToken();

  const result = await fetchApi<WaitlistListResponse>('/tx/waitlists', { token });
  if (!result.ok) {
    return (
      <ErrorPanel
        title="Lista de espera"
        status={result.error.status}
        error={result.error.error}
        code={result.error.code}
      />
    );
  }

  async function createSubmit(formData: FormData): Promise<void> {
    'use server';
    const r = await createWaitlistAction(null, formData);
    if (!r.ok) {
      redirect(
        `/lista-de-espera?flash=${encodeURIComponent(r.error)}&flash_code=${encodeURIComponent(r.code ?? '')}`,
      );
    }
    redirect('/lista-de-espera?flash=created');
  }

  async function materializeSubmit(formData: FormData): Promise<void> {
    'use server';
    const waitlistId = (formData.get('waitlistId') ?? '').toString();
    const r = await materializeWaitlistAction(waitlistId);
    if (!r.ok) {
      redirect(
        `/lista-de-espera?flash=${encodeURIComponent(r.error)}&flash_code=${encodeURIComponent(r.code ?? '')}`,
      );
    }
    redirect(`/lista-de-espera?flash=materialized&flash_pedido=${encodeURIComponent(r.data.pedido.id)}`);
  }

  return (
    <section style={{ padding: '2rem', maxWidth: 1100, margin: '0 auto' }}>
      <h1>Lista de espera</h1>
      <Alert variant="info">
        <strong>Regla I3 / v974:</strong> la lista de espera <em>no</em> reserva
        stock. Es una pre-carga. Al {'"Promover a pedido"'} se crea un pedido
        pending que recien compromete stock al confirmarlo.
      </Alert>

      {sp.flash === 'created' ? <Alert variant="success">Waitlist creada.</Alert> : null}
      {sp.flash === 'materialized' ? (
        <Alert variant="success">
          Pedido creado desde waitlist:{' '}
          {sp.flash_pedido ? (
            <Link href={`/pedidos/${encodeURIComponent(sp.flash_pedido)}`}>
              <code>{sp.flash_pedido}</code>
            </Link>
          ) : null}
          .
        </Alert>
      ) : null}
      {sp.flash && sp.flash !== 'created' && sp.flash !== 'materialized' ? (
        <Alert variant="error">
          Error: {sp.flash}
          {sp.flash_code ? ` (${sp.flash_code})` : ''}
        </Alert>
      ) : null}

      <details open style={{ marginBottom: '1.5rem' }}>
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Nueva pre-carga</summary>
        <form
          action={createSubmit}
          style={{ display: 'grid', gap: '0.75rem', marginTop: '0.75rem', maxWidth: 640 }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            Vendedor ID
            <input name="vendedorId" type="text" required maxLength={64} style={{ padding: '0.4rem' }} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            Cliente ID
            <input name="clienteId" type="text" required maxLength={64} style={{ padding: '0.4rem' }} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            Items (JSON)
            <textarea
              name="items_json"
              required
              rows={5}
              defaultValue='[{"sku":"SKU-001","cantidad":1,"precioUnitario":100}]'
              style={{ padding: '0.4rem', fontFamily: 'monospace', fontSize: 12 }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            Notas (opcional)
            <textarea name="notas" rows={2} maxLength={1024} style={{ padding: '0.4rem' }} />
          </label>
          <button
            type="submit"
            style={{
              padding: '0.5rem 1rem',
              background: '#111',
              color: '#fff',
              border: 'none',
              borderRadius: 4,
              cursor: 'pointer',
              alignSelf: 'flex-start',
            }}
          >
            Crear waitlist
          </button>
        </form>
      </details>

      <h2>Waitlists activas</h2>
      {result.data.data.length === 0 ? (
        <Empty>Sin waitlists.</Empty>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ borderBottom: '2px solid #333' }}>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}>ID</th>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}>Cliente</th>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}>Vendedor</th>
                <th style={{ textAlign: 'right', padding: '0.5rem' }}>Items</th>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}>Creada</th>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}>Estado</th>
                <th style={{ textAlign: 'left', padding: '0.5rem' }}></th>
              </tr>
            </thead>
            <tbody>
              {result.data.data.map((w) => (
                <tr key={w.id} style={{ borderBottom: '1px solid #ddd' }}>
                  <td style={{ padding: '0.5rem', fontFamily: 'monospace', fontSize: 11 }}>{w.id}</td>
                  <td style={{ padding: '0.5rem' }}>{w.clienteId}</td>
                  <td style={{ padding: '0.5rem' }}>{w.vendedorId}</td>
                  <td style={{ padding: '0.5rem', textAlign: 'right' }}>{w.items.length}</td>
                  <td style={{ padding: '0.5rem', fontSize: 12 }}>
                    {new Date(w.createdAt).toLocaleString('es-AR')}
                  </td>
                  <td style={{ padding: '0.5rem' }}>
                    {w.materializedPedidoId ? (
                      <Link href={`/pedidos/${encodeURIComponent(w.materializedPedidoId)}`}>
                        pedido {w.materializedPedidoId}
                      </Link>
                    ) : (
                      <span style={{ fontSize: 12, color: '#8a6d3b' }}>pre-carga</span>
                    )}
                  </td>
                  <td style={{ padding: '0.5rem' }}>
                    {w.materializedPedidoId === null ? (
                      <form action={materializeSubmit}>
                        <input type="hidden" name="waitlistId" value={w.id} />
                        <button
                          type="submit"
                          style={{
                            padding: '0.3rem 0.6rem',
                            background: '#1a7f37',
                            color: '#fff',
                            border: 'none',
                            borderRadius: 4,
                            cursor: 'pointer',
                            fontSize: 12,
                          }}
                        >
                          Promover a pedido
                        </button>
                      </form>
                    ) : null}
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
