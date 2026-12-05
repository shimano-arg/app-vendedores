import Link from 'next/link';
import { fetchApi } from '../../../lib/api-client';
import { getAuthToken } from '../../../lib/auth-token';
import type { TargetListResponse } from '@shimano/shared';
import {
  Card,
  MetricCard,
  colors,
  spacing,
  typography,
} from '../../../src/design-system';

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
 * R24 P5.D — Detalle targets por vendedor replicando legacy.
 *
 * Replica el pane legacy con metricas anuales (total ARS, promedio
 * mensual, total visitas) + tabla mensual con desglose por familia.
 */
export default async function TargetsByVendedorPage({
  params,
}: {
  params: Promise<{ vendedorId: string }>;
}) {
  const { vendedorId } = await params;
  const token = await getAuthToken();
  const result = await fetchApi<TargetListResponse>(
    `/targets?vendedorId=${encodeURIComponent(vendedorId)}&limit=200`,
    { token },
  );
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
        <Link
          href="/targets"
          style={{ color: colors.primary, textDecoration: 'none' }}
        >
          ← Volver
        </Link>
        <h1 style={{ fontSize: typography.sizes.xl }}>Targets · {vendedorId}</h1>
        <p role="alert" style={{ color: colors.danger }}>
          No se pudo cargar ({result.error.error}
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
  const promedio = result.data.data.length
    ? sumArs / result.data.data.length
    : 0;

  return (
    <section
      data-testid="target-detail"
      style={{
        padding: spacing['3xl'],
        maxWidth: 1040,
        margin: '0 auto',
        fontFamily: typography.fontFamily,
      }}
    >
      <Link
        href="/targets"
        style={{ color: colors.primary, textDecoration: 'none', fontSize: typography.sizes.sm }}
      >
        ← Volver
      </Link>
      <header style={{ marginTop: spacing.lg, marginBottom: spacing['3xl'] }}>
        <div
          style={{
            fontSize: typography.sizes.sm,
            fontFamily: 'ui-monospace, Menlo, monospace',
            color: colors.textSecondary,
          }}
        >
          {vendedorId}
        </div>
        <h1
          style={{
            fontSize: typography.sizes.xl,
            letterSpacing: typography.letterSpacing.tight,
            margin: `${spacing.sm} 0 0`,
          }}
        >
          Targets por vendedor
        </h1>
      </header>

      <div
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
        <MetricCard label="Total ARS" value={fmtArs(sumArs)} />
        <MetricCard label="Promedio mensual" value={fmtArs(promedio)} />
        <MetricCard
          label="Total visitas"
          value={sumVisitas.toLocaleString('es-AR')}
        />
      </div>

      <Card title="Detalle mensual" padded={false}>
        <table
          data-testid="target-months-table"
          style={{
            width: '100%',
            borderCollapse: 'collapse',
            fontFamily: typography.fontFamily,
          }}
        >
          <thead>
            <tr style={{ background: colors.bgSecondary }}>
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
                key={`${t.year}-${t.month}`}
                style={{ borderBottom: `1px solid ${colors.border}` }}
              >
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
                  {t.targetByFamily.REEL !== null ? fmtArs(t.targetByFamily.REEL) : '—'}
                </td>
                <td
                  style={{
                    ...td,
                    textAlign: 'right',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {t.targetByFamily.CANAS !== null ? fmtArs(t.targetByFamily.CANAS) : '—'}
                </td>
                <td
                  style={{
                    ...td,
                    textAlign: 'right',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {t.targetByFamily.LINEAS !== null ? fmtArs(t.targetByFamily.LINEAS) : '—'}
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
