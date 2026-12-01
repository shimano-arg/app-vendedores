import { redirect } from 'next/navigation';
import Link from 'next/link';
import type { RepartoState } from '@shimano/shared';
import { fetchApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import { Alert, Empty } from '../components/Feedback';
import {
  createRepartoAction,
  addItemRepartoAction,
  markDeliveredAction,
} from './actions';

/**
 * R17 Frente B — Pantalla /reparto (admin).
 *
 * Reparto consume stock ASIG y marca delivered (I4). NO vende.
 * El transito dep 11 -> dep 12 (Pablo, 6-7d antes dep 11) lo registra
 * backend via stock.movements al markDelivered. Esta pantalla lo
 * expone como lista + crear + ver items + marcar entregado.
 *
 * El endpoint GET /tx/repartos/:id devuelve {reparto, items}, pero NO
 * hay GET /tx/repartos (lista). Por eso el buscador por id es la via
 * principal; ampliar el endpoint queda para un bloque siguiente.
 */

interface PageSearch {
  readonly id?: string;
  readonly flash?: string;
  readonly flash_code?: string;
}

interface RepartoDetail {
  readonly reparto: {
    readonly id: string;
    readonly ruta: string;
    readonly choferId: string | null;
    readonly fechaSalida: string;
    readonly state: RepartoState;
    readonly createdAt: string;
  };
  readonly items: readonly {
    readonly id: string;
    readonly repartoId: string;
    readonly stockAsignadoId: string;
    readonly qtyAEntregar: number;
    readonly qtyEntregada: number;
    readonly entregadoAt: string | null;
  }[];
}

export default async function RepartoPage({
  searchParams,
}: {
  readonly searchParams?: Promise<PageSearch>;
}) {
  const sp = (await searchParams) ?? {};
  const token = await getAuthToken();

  let detail: RepartoDetail | null = null;
  let detailErr: { status: number; error: string; code?: string } | null = null;
  if (sp.id) {
    const r = await fetchApi<RepartoDetail>(`/tx/repartos/${encodeURIComponent(sp.id)}`, { token });
    if (r.ok) detail = r.data;
    else detailErr = r.error;
  }

  async function createSubmit(formData: FormData): Promise<void> {
    'use server';
    const r = await createRepartoAction(null, formData);
    if (!r.ok) {
      redirect(
        `/reparto?flash=${encodeURIComponent(r.error)}&flash_code=${encodeURIComponent(r.code ?? '')}`,
      );
    }
    redirect(`/reparto?id=${encodeURIComponent(r.data.id)}&flash=created`);
  }

  async function addItemSubmit(formData: FormData): Promise<void> {
    'use server';
    const repartoId = (formData.get('repartoId') ?? '').toString();
    const r = await addItemRepartoAction(null, formData);
    if (!r.ok) {
      redirect(
        `/reparto?id=${encodeURIComponent(repartoId)}&flash=${encodeURIComponent(r.error)}`,
      );
    }
    redirect(`/reparto?id=${encodeURIComponent(repartoId)}&flash=item_added`);
  }

  async function deliverSubmit(formData: FormData): Promise<void> {
    'use server';
    const repartoId = (formData.get('repartoId') ?? '').toString();
    const r = await markDeliveredAction(null, formData);
    if (!r.ok) {
      redirect(
        `/reparto?id=${encodeURIComponent(repartoId)}&flash=${encodeURIComponent(r.error)}`,
      );
    }
    redirect(`/reparto?id=${encodeURIComponent(repartoId)}&flash=delivered`);
  }

  return (
    <section style={{ padding: '2rem', maxWidth: 1100, margin: '0 auto' }}>
      <h1>Reparto</h1>
      <p style={{ color: '#555' }}>
        Admin-only. I4: consume stock ASIG, NO vende. El transito dep 11 -&gt;
        dep 12 (Pablo) impacta stock al marcar delivered.
      </p>

      {sp.flash === 'created' ? <Alert variant="success">Reparto creado.</Alert> : null}
      {sp.flash === 'item_added' ? <Alert variant="success">Item agregado al reparto.</Alert> : null}
      {sp.flash === 'delivered' ? <Alert variant="success">Item marcado como entregado.</Alert> : null}
      {sp.flash &&
      sp.flash !== 'created' &&
      sp.flash !== 'item_added' &&
      sp.flash !== 'delivered' ? (
        <Alert variant="error">
          Error: {sp.flash}
          {sp.flash_code ? ` (${sp.flash_code})` : ''}
        </Alert>
      ) : null}

      <details open={!sp.id} style={{ marginBottom: '1.5rem' }}>
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Nuevo reparto</summary>
        <form
          action={createSubmit}
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
            gap: '0.75rem',
            marginTop: '0.75rem',
            padding: '1rem',
            background: '#fafafa',
            borderRadius: 4,
          }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            Ruta
            <input name="ruta" type="text" required maxLength={64} style={{ padding: '0.4rem' }} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            Chofer (opcional)
            <input name="choferId" type="text" maxLength={64} style={{ padding: '0.4rem' }} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            Fecha salida
            <input name="fechaSalida" type="date" required style={{ padding: '0.4rem' }} />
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
              Crear reparto
            </button>
          </div>
        </form>
      </details>

      <form method="GET" action="/reparto" style={{ marginTop: '1rem', maxWidth: 380 }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          Ver reparto por ID
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <input
              name="id"
              type="text"
              defaultValue={sp.id ?? ''}
              placeholder="reparto-123"
              style={{ padding: '0.4rem', flex: 1 }}
            />
            <button type="submit" style={{ padding: '0.4rem 0.75rem' }}>
              Buscar
            </button>
          </div>
        </label>
      </form>

      {sp.id ? (
        detailErr ? (
          <Alert variant="error">
            No se pudo cargar: {detailErr.error} (HTTP {detailErr.status})
          </Alert>
        ) : detail ? (
          <div style={{ marginTop: '1.5rem' }}>
            <h2>
              Reparto <code>{detail.reparto.id}</code>
            </h2>
            <ul style={{ fontSize: 14 }}>
              <li>Ruta: {detail.reparto.ruta}</li>
              <li>Chofer: {detail.reparto.choferId ?? '—'}</li>
              <li>Fecha salida: {detail.reparto.fechaSalida}</li>
              <li>Estado: {detail.reparto.state}</li>
            </ul>

            <details style={{ marginBottom: '1rem' }}>
              <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Agregar item</summary>
              <form
                action={addItemSubmit}
                style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginTop: '0.5rem' }}
              >
                <input type="hidden" name="repartoId" value={detail.reparto.id} />
                <input
                  name="stockAsignadoId"
                  placeholder="asig-id"
                  required
                  style={{ padding: '0.4rem' }}
                />
                <input
                  name="qtyAEntregar"
                  type="number"
                  min={1}
                  step={1}
                  placeholder="qty"
                  required
                  style={{ padding: '0.4rem', width: 100 }}
                />
                <button
                  type="submit"
                  style={{
                    padding: '0.4rem 0.8rem',
                    background: '#111',
                    color: '#fff',
                    border: 'none',
                    borderRadius: 4,
                    cursor: 'pointer',
                  }}
                >
                  Agregar
                </button>
              </form>
            </details>

            <h3>Items ({detail.items.length})</h3>
            {detail.items.length === 0 ? (
              <Empty>Sin items en este reparto.</Empty>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ borderBottom: '2px solid #333' }}>
                      <th style={{ textAlign: 'left', padding: '0.5rem' }}>ID</th>
                      <th style={{ textAlign: 'left', padding: '0.5rem' }}>ASIG</th>
                      <th style={{ textAlign: 'right', padding: '0.5rem' }}>A entregar</th>
                      <th style={{ textAlign: 'right', padding: '0.5rem' }}>Entregado</th>
                      <th style={{ textAlign: 'left', padding: '0.5rem' }}>Entregado at</th>
                      <th style={{ textAlign: 'left', padding: '0.5rem' }}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.items.map((it) => (
                      <tr key={it.id} style={{ borderBottom: '1px solid #ddd' }}>
                        <td style={{ padding: '0.5rem', fontFamily: 'monospace', fontSize: 11 }}>
                          {it.id}
                        </td>
                        <td style={{ padding: '0.5rem', fontFamily: 'monospace', fontSize: 11 }}>
                          {it.stockAsignadoId}
                        </td>
                        <td style={{ padding: '0.5rem', textAlign: 'right' }}>
                          {it.qtyAEntregar}
                        </td>
                        <td style={{ padding: '0.5rem', textAlign: 'right' }}>
                          {it.qtyEntregada}
                        </td>
                        <td style={{ padding: '0.5rem', fontSize: 12 }}>
                          {it.entregadoAt
                            ? new Date(it.entregadoAt).toLocaleString('es-AR')
                            : '—'}
                        </td>
                        <td style={{ padding: '0.5rem' }}>
                          {it.entregadoAt === null ? (
                            <form action={deliverSubmit} style={{ display: 'flex', gap: 4 }}>
                              <input type="hidden" name="repartoId" value={detail.reparto.id} />
                              <input type="hidden" name="repartoItemId" value={it.id} />
                              <input
                                name="qtyEntregada"
                                type="number"
                                min={1}
                                step={1}
                                defaultValue={it.qtyAEntregar}
                                style={{ padding: '0.3rem', width: 70, fontSize: 12 }}
                                required
                              />
                              <button
                                type="submit"
                                style={{
                                  padding: '0.3rem 0.5rem',
                                  background: '#1a7f37',
                                  color: '#fff',
                                  border: 'none',
                                  borderRadius: 4,
                                  cursor: 'pointer',
                                  fontSize: 12,
                                }}
                              >
                                Entregar
                              </button>
                            </form>
                          ) : (
                            <span style={{ fontSize: 12, color: '#1a7f37' }}>entregado</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : null
      ) : (
        <p style={{ marginTop: '1rem', color: '#555' }}>
          Crea un reparto nuevo o busca uno existente por id. (GET /tx/repartos
          sin id aun no esta disponible.)
        </p>
      )}

      <p style={{ marginTop: '2rem', fontSize: 13, color: '#666' }}>
        <Link href="/stock-asignado">Ver stock asignado</Link>
      </p>
    </section>
  );
}
