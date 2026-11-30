import Link from 'next/link';
import { fetchApi } from '../../lib/api-client';
import type { TargetListResponse } from '@shimano/shared';

const MONTH_NAMES = [
  'Ene',
  'Feb',
  'Mar',
  'Abr',
  'May',
  'Jun',
  'Jul',
  'Ago',
  'Sep',
  'Oct',
  'Nov',
  'Dic',
];

/**
 * R15 §9 Bloque C (3) — /targets (Server Component).
 */
export default async function TargetsPage() {
  const result = await fetchApi<TargetListResponse>('/targets?limit=100');
  if (!result.ok) {
    return (
      <section style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}>
        <h1>Targets</h1>
        <p role="alert" style={{ color: '#a00' }}>
          No se pudo cargar el listado ({result.error.error}
          {result.error.status > 0 ? ` · HTTP ${result.error.status}` : ''}).
        </p>
      </section>
    );
  }
  const fmtArs = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 0 });

  return (
    <section style={{ padding: '2rem', maxWidth: 1040, margin: '0 auto' }}>
      <h1>Targets</h1>
      <p>
        Total: <strong>{result.data.total}</strong>
      </p>
      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '1rem' }}>
        <thead>
          <tr style={{ borderBottom: '2px solid #333' }}>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Vendedor</th>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Ano</th>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Mes</th>
            <th style={{ textAlign: 'right', padding: '0.5rem' }}>Target ARS</th>
            <th style={{ textAlign: 'right', padding: '0.5rem' }}>Reel</th>
            <th style={{ textAlign: 'right', padding: '0.5rem' }}>Canas</th>
            <th style={{ textAlign: 'right', padding: '0.5rem' }}>Lineas</th>
            <th style={{ textAlign: 'right', padding: '0.5rem' }}>Visitas</th>
          </tr>
        </thead>
        <tbody>
          {result.data.data.map((t) => (
            <tr key={`${t.vendedorId}-${t.year}-${t.month}`} style={{ borderBottom: '1px solid #ddd' }}>
              <td style={{ padding: '0.5rem', fontFamily: 'monospace' }}>
                <Link href={`/targets/${t.vendedorId}`}>{t.vendedorId}</Link>
              </td>
              <td style={{ padding: '0.5rem' }}>{t.year}</td>
              <td style={{ padding: '0.5rem' }}>{MONTH_NAMES[t.month]}</td>
              <td style={{ padding: '0.5rem', textAlign: 'right' }}>$ {fmtArs(t.targetArs)}</td>
              <td style={{ padding: '0.5rem', textAlign: 'right' }}>
                {t.targetByFamily.REEL !== null ? '$ ' + fmtArs(t.targetByFamily.REEL) : '—'}
              </td>
              <td style={{ padding: '0.5rem', textAlign: 'right' }}>
                {t.targetByFamily.CANAS !== null ? '$ ' + fmtArs(t.targetByFamily.CANAS) : '—'}
              </td>
              <td style={{ padding: '0.5rem', textAlign: 'right' }}>
                {t.targetByFamily.LINEAS !== null ? '$ ' + fmtArs(t.targetByFamily.LINEAS) : '—'}
              </td>
              <td style={{ padding: '0.5rem', textAlign: 'right' }}>
                {t.targetVisitas ?? '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
