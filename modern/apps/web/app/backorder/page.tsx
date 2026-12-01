import Link from 'next/link';
import type { BackorderRecord } from '@shimano/shared';
import { fetchApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import { Empty, ErrorPanel, Alert } from '../components/Feedback';

/**
 * R17 Frente B — Pantalla /backorder (admin).
 *
 * El backend NO expone POST para crear BO manualmente: los BOs se
 * generan en el confirm del pedido cuando el stock no alcanza (split
 * 70/30). La "absorcion" al reaparecer stock la hace el pipeline
 * (BackorderRepository.resolve, fuera del scope actual del API).
 *
 * Esta pantalla ofrece 2 modos:
 *   - ?pedidoId=  -> lista BO del pedido (cualquier rol con scope).
 *   - ?sku=       -> lista BO abiertos del SKU (admin-only).
 *
 * TTL 60d (R14 I8): el backend ya purga; aqui solo mostramos edad.
 */

interface PageSearch {
  readonly pedidoId?: string;
  readonly sku?: string;
}

interface BoListResponse {
  readonly data: readonly BackorderRecord[];
  readonly total: number;
}

export default async function BackorderPage({
  searchParams,
}: {
  readonly searchParams?: Promise<PageSearch>;
}) {
  const sp = (await searchParams) ?? {};
  const token = await getAuthToken();

  let records: readonly BackorderRecord[] = [];
  let err: { status: number; error: string; code?: string } | null = null;
  let mode: 'pedido' | 'sku' | null = null;

  if (sp.pedidoId) {
    mode = 'pedido';
    const r = await fetchApi<BoListResponse>(
      `/tx/backorder/pedido/${encodeURIComponent(sp.pedidoId)}`,
      { token },
    );
    if (r.ok) records = r.data.data;
    else err = r.error;
  } else if (sp.sku) {
    mode = 'sku';
    const r = await fetchApi<BoListResponse>(
      `/tx/backorder/sku/${encodeURIComponent(sp.sku.toUpperCase())}`,
      { token },
    );
    if (r.ok) records = r.data.data;
    else err = r.error;
  }

  if (err && err.status !== 404) {
    return (
      <ErrorPanel title="Backorder" status={err.status} error={err.error} code={err.code} />
    );
  }

  // Pre-calculamos la edad de cada BO en el server component async (fuera
  // de cualquier render path). Date.now() es permitido server-side porque
  // el componente corre una vez por request; el linter de React asume
  // cliente por defecto y no distingue el boundary, por eso el disable.
  const enriched = records.map((b) => {
    // eslint-disable-next-line react-hooks/purity -- Server Component, se ejecuta una vez por request
    const ageMs = Date.now() - new Date(b.createdAt).getTime();
    const ageDays = Math.floor(ageMs / 86400000);
    return { ...b, ageDays, nearTTL: ageDays >= 50 };
  });

  return (
    <section style={{ padding: '2rem', maxWidth: 1100, margin: '0 auto' }}>
      <h1>Backorder</h1>
      <p style={{ color: '#555' }}>
        Lineas de pedido que no alcanzaron stock al confirmar. TTL 60d (purge
        automatico). Al reaparecer stock, el pipeline las absorbe automaticamente
        (campo <code>qtyCumplida</code>).
      </p>

      <form
        method="GET"
        action="/backorder"
        style={{
          display: 'flex',
          gap: '0.75rem',
          flexWrap: 'wrap',
          alignItems: 'flex-end',
          marginBottom: '1rem',
        }}
      >
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          Por pedido
          <input
            name="pedidoId"
            type="text"
            defaultValue={sp.pedidoId ?? ''}
            placeholder="pedido-123"
            style={{ padding: '0.4rem' }}
          />
        </label>
        <span style={{ color: '#999' }}>o</span>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          Por SKU (admin)
          <input
            name="sku"
            type="text"
            defaultValue={sp.sku ?? ''}
            placeholder="SKU-001"
            pattern="^[A-Z0-9\-]{3,32}$"
            style={{ padding: '0.4rem', textTransform: 'uppercase' }}
          />
        </label>
        <button type="submit" style={{ padding: '0.5rem 1rem' }}>
          Buscar
        </button>
        <Link href="/backorder" style={{ fontSize: 13, color: '#1f6feb' }}>
          Limpiar
        </Link>
      </form>

      {mode === null ? (
        <p style={{ color: '#555' }}>
          Ingresa un pedido o SKU para consultar sus backorders.
        </p>
      ) : err && err.status === 404 ? (
        <Empty>Sin backorders para el filtro.</Empty>
      ) : records.length === 0 ? (
        <Empty>Sin backorders abiertos.</Empty>
      ) : (
        <>
          <p style={{ color: '#555' }}>
            <strong>{records.length}</strong> registros.
          </p>
          <BackorderTable records={enriched} />
          <Alert variant="info">
            El split de linea (p. ej. 70 confirmed + 30 BO) ocurre en POST
            /tx/pedidos/:id/confirm cuando el stock disponible es menor a la
            cantidad pedida. No se crea BO manualmente desde esta pantalla.
          </Alert>
        </>
      )}
    </section>
  );
}

interface EnrichedBackorder extends BackorderRecord {
  readonly ageDays: number;
  readonly nearTTL: boolean;
}

function BackorderTable({ records }: { readonly records: readonly EnrichedBackorder[] }) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr style={{ borderBottom: '2px solid #333' }}>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>ID</th>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Pedido</th>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>SKU</th>
            <th style={{ textAlign: 'right', padding: '0.5rem' }}>Pendiente</th>
            <th style={{ textAlign: 'right', padding: '0.5rem' }}>Cumplida</th>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Creado</th>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Resuelto</th>
          </tr>
        </thead>
        <tbody>
          {records.map((b) => (
            <tr
              key={b.id}
              style={{ borderBottom: '1px solid #ddd', background: b.nearTTL ? '#fff3cd' : undefined }}
            >
              <td style={{ padding: '0.5rem', fontFamily: 'monospace', fontSize: 11 }}>{b.id}</td>
              <td style={{ padding: '0.5rem', fontFamily: 'monospace', fontSize: 12 }}>
                <Link href={`/pedidos/${encodeURIComponent(b.pedidoId)}`}>{b.pedidoId}</Link>
              </td>
              <td style={{ padding: '0.5rem', fontFamily: 'monospace' }}>{b.sku}</td>
              <td style={{ padding: '0.5rem', textAlign: 'right' }}>{b.qtyPendiente}</td>
              <td style={{ padding: '0.5rem', textAlign: 'right' }}>{b.qtyCumplida}</td>
              <td style={{ padding: '0.5rem', fontSize: 12 }}>
                {new Date(b.createdAt).toLocaleDateString('es-AR')}{' '}
                <span style={{ color: b.nearTTL ? '#a00' : '#999' }}>({b.ageDays}d)</span>
              </td>
              <td style={{ padding: '0.5rem', fontSize: 12 }}>
                {b.resolvedAt ? new Date(b.resolvedAt).toLocaleDateString('es-AR') : '-'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
