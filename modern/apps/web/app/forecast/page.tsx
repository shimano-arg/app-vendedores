import Link from 'next/link';
import { fetchApi } from '../../lib/api-client';
import type { ForecastListResponse } from '@shimano/shared';

/**
 * R15 §9 Bloque C (2) — Pagina /forecast (Server Component).
 *
 * Solo admin. Lista subfamilias de la corrida actual ordenadas por WAPE asc.
 */
export default async function ForecastPage() {
  const result = await fetchApi<ForecastListResponse>('/forecast?limit=200');
  if (!result.ok) {
    return (
      <section style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}>
        <h1>Forecast</h1>
        <p role="alert" style={{ color: '#a00' }}>
          No se pudo cargar el listado ({result.error.error}
          {result.error.status > 0 ? ` · HTTP ${result.error.status}` : ''}).
        </p>
        <p>
          Solo usuarios con rol <strong>admin</strong> pueden acceder a esta
          seccion.
        </p>
      </section>
    );
  }

  return (
    <section style={{ padding: '2rem', maxWidth: 1040, margin: '0 auto' }}>
      <h1>Forecast</h1>
      {result.data.run !== null ? (
        <p>
          Version <strong>{result.data.run.versionId}</strong> · WAPE mediano{' '}
          {result.data.run.wapeMedian != null
            ? (result.data.run.wapeMedian * 100).toFixed(0) + '%'
            : '—'}{' '}
          · {result.data.run.nSubfamilias} subfamilias
        </p>
      ) : (
        <p>Sin corrida vigente</p>
      )}
      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '1rem' }}>
        <thead>
          <tr style={{ borderBottom: '2px solid #333' }}>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Subfamilia</th>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Enfoque</th>
            <th style={{ textAlign: 'right', padding: '0.5rem' }}>WAPE</th>
            <th style={{ textAlign: 'right', padding: '0.5rem' }}>Horizon</th>
            <th style={{ textAlign: 'right', padding: '0.5rem' }}>Puntos</th>
          </tr>
        </thead>
        <tbody>
          {result.data.data.map((f) => (
            <tr key={f.subfamiliaSlug} style={{ borderBottom: '1px solid #ddd' }}>
              <td style={{ padding: '0.5rem', fontFamily: 'monospace' }}>
                <Link href={`/forecast/${f.subfamiliaSlug}`}>{f.subfamilia}</Link>
              </td>
              <td style={{ padding: '0.5rem' }}>{f.approach}</td>
              <td style={{ padding: '0.5rem', textAlign: 'right' }}>
                {f.wape != null ? (f.wape * 100).toFixed(0) + '%' : '—'}
              </td>
              <td style={{ padding: '0.5rem', textAlign: 'right' }}>{f.horizon}</td>
              <td style={{ padding: '0.5rem', textAlign: 'right' }}>{f.nPoints}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
