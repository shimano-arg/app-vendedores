import { fetchApi } from '../../../lib/api-client';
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
 * R15 §9 Bloque C (3) — Detalle /targets/[vendedorId].
 */
export default async function TargetsByVendedorPage({
  params,
}: {
  params: Promise<{ vendedorId: string }>;
}) {
  const { vendedorId } = await params;
  const result = await fetchApi<TargetListResponse>(
    `/targets?vendedorId=${encodeURIComponent(vendedorId)}&limit=200`,
  );
  if (!result.ok) {
    return (
      <section style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}>
        <h1>Targets · {vendedorId}</h1>
        <p role="alert" style={{ color: '#a00' }}>
          No se pudo cargar ({result.error.error}
          {result.error.status > 0 ? ` · HTTP ${result.error.status}` : ''}).
        </p>
      </section>
    );
  }
  const fmtArs = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 0 });

  return (
    <section style={{ padding: '2rem', maxWidth: 960, margin: '0 auto' }}>
      <h1>Targets · {vendedorId}</h1>
      <p>
        Entradas: <strong>{result.data.total}</strong>
      </p>
      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '1rem' }}>
        <thead>
          <tr style={{ borderBottom: '2px solid #333' }}>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Ano</th>
            <th style={{ textAlign: 'left', padding: '0.5rem' }}>Mes</th>
            <th style={{ textAlign: 'right', padding: '0.5rem' }}>Target ARS</th>
            <th style={{ textAlign: 'right', padding: '0.5rem' }}>Visitas</th>
          </tr>
        </thead>
        <tbody>
          {result.data.data.map((t) => (
            <tr key={`${t.year}-${t.month}`} style={{ borderBottom: '1px solid #ddd' }}>
              <td style={{ padding: '0.5rem' }}>{t.year}</td>
              <td style={{ padding: '0.5rem' }}>{MONTH_NAMES[t.month]}</td>
              <td style={{ padding: '0.5rem', textAlign: 'right' }}>$ {fmtArs(t.targetArs)}</td>
              <td style={{ padding: '0.5rem', textAlign: 'right' }}>{t.targetVisitas ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
