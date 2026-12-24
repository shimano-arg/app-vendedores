import Link from 'next/link';
import type { BuyerStats } from '@shimano/shared';
import { fetchApi } from '../../../../lib/api-client';
import { getAuthToken } from '../../../../lib/auth-token';
import { ErrorPanel } from '../../../components/Feedback';

/**
 * R18 §11 — Pantalla /clientes/[id]/buyer (anidada).
 *
 * El id del cliente se usa como cardCode (SAP OCRD). El endpoint
 * GET /buyer/:cardCode devuelve ventanas analíticas (3m, 6m, 12m).
 *
 * Diff legacy↔modern:
 *   - Legacy: card de detalle en CRM con breakdown JSON crudo.
 *   - Modern: nested under /clientes/[id] (jerarquía semántica); el
 *     link flat /buyer/[cardCode] se preserva para compat.
 *
 * Scoping: backend decide si el vendedor puede ver este cardCode
 * (asserVendorScope). 403 ocurre en fetchApi y lo mostramos tal cual.
 *
 * Mobile: usa stack vertical en viewport <768px (CSS @media en globals).
 */

const fmtArs = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 0 });

export default async function ClienteBuyerPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const { id } = await params;
  const token = await getAuthToken();

  const result = await fetchApi<BuyerStats>(`/buyer/${encodeURIComponent(id)}`, { token });

  if (!result.ok) {
    return (
      <ErrorPanel
        title={`Cliente ${id} · Buyer`}
        status={result.error.status}
        error={result.error.error}
        code={result.error.code}
      />
    );
  }

  const data = result.data;

  return (
    <section style={{ padding: '1.5rem', maxWidth: 1040, margin: '0 auto' }}>
      <nav aria-label="Breadcrumb" style={{ fontSize: 12, marginBottom: '0.5rem' }}>
        <Link href="/clientes" style={{ color: '#2563eb' }}>
          Clientes
        </Link>
        {' · '}
        <Link href={`/clientes/${encodeURIComponent(id)}`} style={{ color: '#2563eb' }}>
          {data.cardName ?? id}
        </Link>
        {' · '}
        <span style={{ color: '#6b7280' }}>Buyer</span>
      </nav>

      <header style={{ marginBottom: '1.5rem' }}>
        <h1 style={{ fontSize: 24, fontWeight: 700 }}>Buyer · {data.cardCode}</h1>
        <p style={{ fontSize: 13, color: '#6b7280', margin: '0.25rem 0 0' }}>
          <strong>{data.cardName ?? '—'}</strong> · {data.provincia ?? '—'} /{' '}
          {data.localidad ?? '—'}
        </p>
      </header>

      {data.windows.map((w) => (
        <article
          key={w.windowMonths}
          aria-label={`Ventana ${w.windowMonths} meses`}
          style={{
            background: 'white',
            border: '1px solid #e5e7eb',
            borderRadius: 8,
            padding: '1rem 1.25rem',
            marginBottom: '1rem',
          }}
        >
          <h2 style={{ fontSize: 16, fontWeight: 600, margin: '0 0 0.75rem' }}>
            Ventana {w.windowMonths} meses
          </h2>
          <dl
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
              gap: '0.5rem',
              margin: 0,
              fontSize: 13,
            }}
          >
            <div>
              <dt style={{ color: '#6b7280', fontSize: 11 }}>Monto total (neto)</dt>
              <dd style={{ margin: 0, fontWeight: 600 }}>$ {fmtArs(w.montoTotal)}</dd>
            </div>
            <div>
              <dt style={{ color: '#6b7280', fontSize: 11 }}>Facturas</dt>
              <dd style={{ margin: 0, fontWeight: 600 }}>{w.facturasCount}</dd>
            </div>
            <div>
              <dt style={{ color: '#6b7280', fontSize: 11 }}>Monto promedio</dt>
              <dd style={{ margin: 0, fontWeight: 600 }}>$ {fmtArs(w.montoPromedio)}</dd>
            </div>
            <div>
              <dt style={{ color: '#6b7280', fontSize: 11 }}>Facturas/mes</dt>
              <dd style={{ margin: 0, fontWeight: 600 }}>{w.facturasPorMes}</dd>
            </div>
            <div>
              <dt style={{ color: '#6b7280', fontSize: 11 }}>Frecuencia (días)</dt>
              <dd style={{ margin: 0, fontWeight: 600 }}>{w.frecuenciaDias ?? '—'}</dd>
            </div>
            <div>
              <dt style={{ color: '#6b7280', fontSize: 11 }}>Última compra</dt>
              <dd style={{ margin: 0, fontWeight: 600 }}>{w.ultimaCompra ?? '—'}</dd>
            </div>
          </dl>

          {w.topSkus.length > 0 && (
            <div style={{ marginTop: '0.75rem' }}>
              <h3 style={{ fontSize: 13, fontWeight: 600, margin: '0 0 0.5rem' }}>
                Top SKUs (hasta 10)
              </h3>
              <ol style={{ margin: 0, paddingLeft: '1.25rem', fontSize: 12, color: '#374151' }}>
                {w.topSkus.slice(0, 10).map((s) => (
                  <li key={s.sku} style={{ marginBottom: 2 }}>
                    <strong>{s.sku}</strong> · {s.nombre} · $ {fmtArs(s.monto)} ({s.pctMonto}%)
                  </li>
                ))}
              </ol>
            </div>
          )}
        </article>
      ))}

      <footer style={{ marginTop: '1rem', fontSize: 12, color: '#6b7280' }}>
        <Link href={`/buyer/${encodeURIComponent(id)}`} style={{ color: '#2563eb' }}>
          Ver versión legacy-compat /buyer/[cardCode]
        </Link>
      </footer>
    </section>
  );
}
