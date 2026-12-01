import Link from 'next/link';
import { redirect } from 'next/navigation';
import { fetchApi } from '../../../../lib/api-client';
import { getAuthToken } from '../../../../lib/auth-token';
import { ErrorPanel, Alert } from '../../../components/Feedback';
import { addLineAction, updateLineAction, deleteLineAction } from '../../actions';

/**
 * Shape persistida (desde /tx/pedidos/:id — PedidoWithLines).
 * Diferente del Pedido Zod en @shimano/shared (que define el payload CREATE).
 */
interface PedidoDetailLine {
  readonly id: string;
  readonly sku: string;
  readonly cantidad: number;
  readonly precioUnitario: number;
  readonly estado?: string;
}
interface PedidoDetail {
  readonly id: string;
  readonly vendedorId: string;
  readonly clienteId: string;
  readonly state: string;
  readonly lineas: readonly PedidoDetailLine[];
}

/**
 * R18 §11 — Pantalla /pedidos/[id]/editar (Server Component).
 *
 * Edición REAL de líneas (no solo confirm/cancel):
 *   - Add line: form POST → addLineAction → POST /tx/pedidos/:id/lines
 *   - Update qty/precio: form → updateLineAction → PATCH .../lines/:lineId
 *   - Remove line: form → deleteLineAction → DELETE .../lines/:lineId
 *
 * Validación:
 *   - state=draft|pending editable; otros estados redirigen al detalle.
 *   - Scope vendedor: backend valida con asserVendorScope (403 si falla).
 *
 * Diff legacy↔modern:
 *   - Legacy: modal in-place con inputs reactivos + Firestore batch writes.
 *   - Modern: form-driven Server Actions; revalidatePath post-mutation.
 *     Beneficio: no JS client requerido para funcionar (progressive enhancement).
 */

interface PageParams {
  readonly id: string;
}
interface PageSearch {
  readonly flash?: string;
  readonly flash_code?: string;
}

const EDITABLE_STATES = new Set(['draft', 'pending']);

async function getPedido(id: string, token: string | undefined): Promise<PedidoDetail | null> {
  const result = await fetchApi<PedidoDetail>(`/tx/pedidos/${encodeURIComponent(id)}`, { token });
  return result.ok ? result.data : null;
}

export default async function PedidoEditarPage({
  params,
  searchParams,
}: {
  readonly params: Promise<PageParams>;
  readonly searchParams?: Promise<PageSearch>;
}) {
  const { id } = await params;
  const sp = (await searchParams) ?? {};
  const token = await getAuthToken();

  if (!token) {
    return (
      <ErrorPanel
        title="Editar pedido"
        status={401}
        error="auth_required"
        code="no_token"
      />
    );
  }

  const pedido = await getPedido(id, token);
  if (!pedido) {
    return <ErrorPanel title="Editar pedido" status={404} error="pedido_not_found" />;
  }

  if (!EDITABLE_STATES.has(pedido.state)) {
    redirect(
      `/pedidos/${encodeURIComponent(id)}?flash=not_editable&flash_code=state_${pedido.state}`,
    );
  }

  const lineas = pedido.lineas ?? [];

  return (
    <section style={{ padding: '1.5rem', maxWidth: 960, margin: '0 auto' }}>
      <nav aria-label="Breadcrumb" style={{ fontSize: 12, marginBottom: '0.5rem' }}>
        <Link href="/pedidos" style={{ color: '#2563eb' }}>
          Pedidos
        </Link>
        {' · '}
        <Link href={`/pedidos/${encodeURIComponent(id)}`} style={{ color: '#2563eb' }}>
          {id.slice(0, 12)}
        </Link>
        {' · '}
        <span style={{ color: '#6b7280' }}>Editar</span>
      </nav>

      <header style={{ marginBottom: '1.25rem' }}>
        <h1 style={{ fontSize: 24, fontWeight: 700 }}>Editar pedido</h1>
        <p style={{ fontSize: 13, color: '#6b7280', margin: '0.25rem 0 0' }}>
          Estado actual: <strong>{pedido.state}</strong> · Líneas: {lineas.length}
        </p>
      </header>

      {sp.flash && (
        <Alert variant={sp.flash === 'ok' ? 'success' : 'error'}>
          {sp.flash === 'ok' ? 'Operación OK.' : `Error: ${sp.flash_code ?? sp.flash}`}
        </Alert>
      )}

      {/* ===== Líneas existentes ===== */}
      <section
        aria-label="Líneas existentes"
        style={{ background: 'white', border: '1px solid #e5e7eb', borderRadius: 8, padding: '1rem 1.25rem', marginBottom: '1rem' }}
      >
        <h2 style={{ fontSize: 16, fontWeight: 600, margin: '0 0 0.75rem' }}>Líneas</h2>
        {lineas.length === 0 ? (
          <p style={{ fontSize: 12, color: '#6b7280' }}>Sin líneas. Agregá una abajo.</p>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: '1px solid #e5e7eb', textAlign: 'left' }}>
                <th style={{ padding: '0.25rem 0.5rem' }}>SKU</th>
                <th style={{ padding: '0.25rem 0.5rem' }}>Cantidad</th>
                <th style={{ padding: '0.25rem 0.5rem' }}>Precio unit.</th>
                <th style={{ padding: '0.25rem 0.5rem' }}>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {lineas.map((l) => (
                <tr key={l.id} style={{ borderBottom: '1px solid #f3f4f6' }}>
                  <td style={{ padding: '0.5rem' }}>
                    <code style={{ fontSize: 12 }}>{l.sku}</code>
                  </td>
                  <td style={{ padding: '0.5rem' }}>
                    <form action={updateLineAction} style={{ display: 'flex', gap: '0.25rem' }}>
                      <input type="hidden" name="pedidoId" value={id} />
                      <input type="hidden" name="lineId" value={l.id} />
                      <input
                        type="number"
                        name="cantidad"
                        defaultValue={l.cantidad}
                        min={1}
                        max={100000}
                        style={{ width: 80, padding: '0.25rem' }}
                      />
                      <button type="submit" style={{ padding: '0.25rem 0.5rem', fontSize: 11 }}>
                        qty
                      </button>
                    </form>
                  </td>
                  <td style={{ padding: '0.5rem' }}>
                    <form action={updateLineAction} style={{ display: 'flex', gap: '0.25rem' }}>
                      <input type="hidden" name="pedidoId" value={id} />
                      <input type="hidden" name="lineId" value={l.id} />
                      <input
                        type="number"
                        name="precioUnitario"
                        defaultValue={l.precioUnitario}
                        min={0}
                        step="0.01"
                        style={{ width: 110, padding: '0.25rem' }}
                      />
                      <button type="submit" style={{ padding: '0.25rem 0.5rem', fontSize: 11 }}>
                        $
                      </button>
                    </form>
                  </td>
                  <td style={{ padding: '0.5rem' }}>
                    <form action={deleteLineAction}>
                      <input type="hidden" name="pedidoId" value={id} />
                      <input type="hidden" name="lineId" value={l.id} />
                      <button
                        type="submit"
                        style={{
                          padding: '0.25rem 0.5rem',
                          background: '#dc2626',
                          color: 'white',
                          border: 0,
                          borderRadius: 4,
                          fontSize: 11,
                        }}
                      >
                        Quitar
                      </button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {/* ===== Agregar nueva línea ===== */}
      <section
        aria-label="Agregar línea"
        style={{ background: 'white', border: '1px solid #e5e7eb', borderRadius: 8, padding: '1rem 1.25rem' }}
      >
        <h2 style={{ fontSize: 16, fontWeight: 600, margin: '0 0 0.75rem' }}>Agregar línea</h2>
        <form action={addLineAction} style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'end' }}>
          <input type="hidden" name="pedidoId" value={id} />
          <label style={{ display: 'flex', flexDirection: 'column', fontSize: 11 }}>
            SKU
            <input
              name="sku"
              required
              minLength={3}
              maxLength={32}
              style={{ padding: '0.25rem 0.5rem', border: '1px solid #e5e7eb', borderRadius: 4 }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', fontSize: 11 }}>
            Cantidad
            <input
              type="number"
              name="cantidad"
              required
              min={1}
              max={100000}
              style={{ padding: '0.25rem 0.5rem', border: '1px solid #e5e7eb', borderRadius: 4, width: 100 }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', fontSize: 11 }}>
            Precio unit.
            <input
              type="number"
              name="precioUnitario"
              required
              min={0}
              step="0.01"
              style={{ padding: '0.25rem 0.5rem', border: '1px solid #e5e7eb', borderRadius: 4, width: 120 }}
            />
          </label>
          <button
            type="submit"
            style={{
              padding: '0.5rem 1rem',
              background: '#111827',
              color: 'white',
              border: 0,
              borderRadius: 4,
              fontWeight: 500,
            }}
          >
            Agregar
          </button>
        </form>
      </section>
    </section>
  );
}
