import { fetchApi } from '../../../lib/api-client';
import type { ForecastSubfamiliaOutput } from '@shimano/shared';

/**
 * R15 §9 Bloque C (2) — Detalle /forecast/[slug].
 */
export default async function ForecastDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const result = await fetchApi<ForecastSubfamiliaOutput>(
    `/forecast/by-slug/${encodeURIComponent(slug)}`,
  );
  if (!result.ok) {
    return (
      <section style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}>
        <h1>Forecast · {slug}</h1>
        <p role="alert" style={{ color: '#a00' }}>
          No se pudo cargar ({result.error.error}
          {result.error.status > 0 ? ` · HTTP ${result.error.status}` : ''}).
        </p>
      </section>
    );
  }
  const data = result.data;
  return (
    <section style={{ padding: '2rem', maxWidth: 960, margin: '0 auto' }}>
      <h1>Forecast · {data.subfamilia}</h1>
      <p>
        <strong>{data.subfamiliaSlug}</strong> · {data.approach}
      </p>
      <ul>
        <li>WAPE: {data.metrics.wape != null ? (data.metrics.wape * 100).toFixed(0) + '%' : '—'}</li>
        <li>Bias: {data.metrics.bias ?? '—'}</li>
        <li>MAE: {data.metrics.mae ?? '—'}</li>
        <li>n_obs: {data.metrics.nObs}</li>
        <li>Horizon: {data.config.horizon} · Backtest {data.config.backtestH ?? '—'} windows {data.config.backtestWindows ?? '—'}</li>
      </ul>
      <h2>Forecast</h2>
      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '0.5rem' }}>
        <thead>
          <tr style={{ borderBottom: '2px solid #333' }}>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Fecha</th>
            <th style={{ textAlign: 'right', padding: '0.5rem' }}>h</th>
            <th style={{ textAlign: 'right', padding: '0.5rem' }}>yHat</th>
            <th style={{ textAlign: 'right', padding: '0.5rem' }}>PI 80</th>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Modelo</th>
          </tr>
        </thead>
        <tbody>
          {data.forecast.map((p) => (
            <tr key={p.ds} style={{ borderBottom: '1px solid #ddd' }}>
              <td style={{ padding: '0.5rem' }}>{p.ds}</td>
              <td style={{ padding: '0.5rem', textAlign: 'right' }}>{p.h}</td>
              <td style={{ padding: '0.5rem', textAlign: 'right' }}>{p.yHat}</td>
              <td style={{ padding: '0.5rem', textAlign: 'right' }}>
                {p.piLo !== null && p.piHi !== null ? `${p.piLo}–${p.piHi}` : '—'}
              </td>
              <td style={{ padding: '0.5rem' }}>{p.model}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
