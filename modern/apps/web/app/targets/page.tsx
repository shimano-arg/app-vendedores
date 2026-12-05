import Link from 'next/link';
import { fetchApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import type { TargetListResponse } from '@shimano/shared';
import {
  Card,
  MetricCard,
  colors,
  spacing,
  typography,
} from '../../src/design-system';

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
 * R24 P5.D — Targets replicando legacy "/targets" pane.
 *
 * Replica el pane legacy con MetricCards de total targets ARS + visitas
 * + tabla detallada con desglose por familia (REEL/CANAS/LINEAS).
 */
export default async function TargetsPage() {
  const token = await getAuthToken();
  const result = await fetchApi<TargetListResponse>('/targets?limit=200', {
    token,
  });
  if (!result.ok) {
    return (
      <section
        style={{
          padding: spacing['3xl'],
          maxWidth: 720,
          margin: '0 auto',
          fontFamily: typography.fontFamily,
        }}
      >
        <h1 style={{ fontSize: typography.sizes.xl, margin: 0 }}>Targets</h1>
        <p role="alert" style={{ color: colors.danger }}>
          No se pudo cargar el listado ({result.error.error}
          {result.error.status > 0 ? ` · HTTP ${result.error.status}` : ''}).
        </p>
      </section>
    );
  }

  const fmtArs = (n: number) =>
    `$ ${n.toLocaleString('es-AR', { maximumFractionDigits: 0 })}`;

  const sumArs = result.data.data.reduce((acc, t) => acc + t.targetArs, 0);
  const sumVisitas = result.data.data.reduce(
    (acc, t) => acc + (t.targetVisitas ?? 0),
    0,
  );
  const vendedoresUnicos = new Set(result.data.data.map((t) => t.vendedorId))
    .size;

  return (
    <section
      data-testid="targets-page"
      style={{
        padding: spacing['3xl'],
        maxWidth: 1200,
        margin: '0 auto',
        fontFamily: typography.fontFamily,
      }}
    >
      <header style={{ marginBottom: spacing['3xl'] }}>
        <h1
          style={{
            fontSize: typography.sizes.xl,
            letterSpacing: typography.letterSpacing.tight,
            margin: 0,
          }}
        >
          Targets
        </h1>
        <p style={{ color: colors.textSecondary, margin: `${spacing.base} 0 0` }}>
          Metas comerciales por vendedor y mes (ARS + visitas).
        </p>
      </header>

      <div
        data-testid="targets-metrics"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: spacing.xl,
          marginBottom: spacing['3xl'],
        }}
      >
        <MetricCard
          label="Entradas"
          value={result.data.total.toString()}
        />
        <MetricCard
          label="Vendedores"
          value={vendedoresUnicos.toString()}
        />
        <MetricCard label="Target ARS" value={fmtArs(sumArs)} />
        <MetricCard
          label="Target visitas"
          value={sumVisitas.toLocaleString('es-AR')}
        />
      </div>

      <Card title="Metas por mes" padded={false}>
        <table
          data-testid="targets-table"
          style={{
            width: '100%',
            borderCollapse: 'collapse',
            fontFamily: typography.fontFamily,
          }}
        >
          <thead>
            <tr style={{ background: colors.bgSecondary }}>
              <th style={th}>Vendedor</th>
              <th style={th}>An&#771;o</th>
              <th style={th}>Mes</th>
              <th style={{ ...th, textAlign: 'right' }}>Target ARS</th>
              <th style={{ ...th, textAlign: 'right' }}>Reel</th>
              <th style={{ ...th, textAlign: 'right' }}>Cañas</th>
              <th style={{ ...th, textAlign: 'right' }}>Lineas</th>
              <th style={{ ...th, textAlign: 'right' }}>Visitas</th>
            </tr>
          </thead>
          <tbody>
            {result.data.data.map((t) => (
              <tr
                key={`${t.vendedorId}-${t.year}-${t.month}`}
                data-testid={`target-row-${t.vendedorId}-${t.year}-${t.month}`}
                style={{ borderBottom: `1px solid ${colors.border}` }}
              >
                <td
                  style={{
                    ...td,
                    fontFamily: 'ui-monospace, Menlo, monospace',
                  }}
                >
                  <Link
                    href={`/targets/${t.vendedorId}`}
                    style={{ color: colors.primary }}
                  >
                    {t.vendedorId}
                  </Link>
                </td>
                <td style={td}>{t.year}</td>
                <td style={td}>{MONTH_NAMES[t.month]}</td>
                <td
                  style={{
                    ...td,
                    textAlign: 'right',
                    fontVariantNumeric: 'tabular-nums',
                    fontWeight: typography.weights.semibold,
                  }}
                >
                  {fmtArs(t.targetArs)}
                </td>
                <td
                  style={{
                    ...td,
                    textAlign: 'right',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {t.targetByFamily.REEL !== null
                    ? fmtArs(t.targetByFamily.REEL)
                    : '—'}
                </td>
                <td
                  style={{
                    ...td,
                    textAlign: 'right',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {t.targetByFamily.CANAS !== null
                    ? fmtArs(t.targetByFamily.CANAS)
                    : '—'}
                </td>
                <td
                  style={{
                    ...td,
                    textAlign: 'right',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {t.targetByFamily.LINEAS !== null
                    ? fmtArs(t.targetByFamily.LINEAS)
                    : '—'}
                </td>
                <td
                  style={{
                    ...td,
                    textAlign: 'right',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {t.targetVisitas ?? '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </section>
  );
}

const th = {
  textAlign: 'left' as const,
  padding: `${spacing.lg} ${spacing.xl}`,
  borderBottom: `1px solid ${colors.border}`,
  color: colors.textSecondary,
  fontSize: typography.sizes.sm,
  fontWeight: typography.weights.semibold,
  textTransform: 'uppercase' as const,
  letterSpacing: typography.letterSpacing.wide,
};

const td = {
  padding: `${spacing.lg} ${spacing.xl}`,
  color: colors.text,
  fontSize: typography.sizes.base,
};
