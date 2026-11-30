import Link from 'next/link';
import { fetchApi } from '../../lib/api-client';
import type { BuyerListResponse } from '@shimano/shared';

/**
 * R15 §9 Bloque C (1) — Pagina /buyer (Server Component).
 *
 * Lista todos los clientes con stats de compra (ventana 24m).
 * Acceso: cualquier rol autenticado (isReader legacy).
 */
export default async function BuyerPage() {
  const result = await fetchApi<BuyerListResponse>('/buyer?limit=100');
  if (!result.ok) {
    return (
      <section style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}>
        <h1>Buyer</h1>
        <p role="alert" style={{ color: '#a00' }}>
          No se pudo cargar el listado ({result.error.error}
          {result.error.status > 0 ? ` · HTTP ${result.error.status}` : ''}).
        </p>
      </section>
    );
  }

  const fmtArs = (n: number) =>
    n.toLocaleString('es-AR', { maximumFractionDigits: 0 });

  return (
    <section style={{ padding: '2rem', maxWidth: 1040, margin: '0 auto' }}>
      <h1>Buyer</h1>
      <p>
        Total: <strong>{result.data.total}</strong>
      </p>
      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '1rem' }}>
        <thead>
          <tr style={{ borderBottom: '2px solid #333' }}>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Card code</th>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Nombre</th>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Provincia</th>
            <th style={{ textAlign: 'right', padding: '0.5rem' }}>Monto 24m</th>
            <th style={{ textAlign: 'right', padding: '0.5rem' }}>Facturas 24m</th>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Ultima compra</th>
            <th style={{ textAlign: 'right', padding: '0.5rem' }}>Dias s/compra</th>
          </tr>
        </thead>
        <tbody>
          {result.data.data.map((b) => (
            <tr key={b.cardCode} style={{ borderBottom: '1px solid #ddd' }}>
              <td style={{ padding: '0.5rem', fontFamily: 'monospace' }}>
                <Link href={`/buyer/${b.cardCode}`}>{b.cardCode}</Link>
              </td>
              <td style={{ padding: '0.5rem' }}>{b.cardName ?? '—'}</td>
              <td style={{ padding: '0.5rem' }}>{b.provincia ?? '—'}</td>
              <td style={{ padding: '0.5rem', textAlign: 'right' }}>$ {fmtArs(b.montoTotal24m)}</td>
              <td style={{ padding: '0.5rem', textAlign: 'right' }}>{b.facturasCount24m}</td>
              <td style={{ padding: '0.5rem' }}>{b.ultimaCompra ?? '—'}</td>
              <td style={{ padding: '0.5rem', textAlign: 'right' }}>
                {b.diasDesdeUltima ?? '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
