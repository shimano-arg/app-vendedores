import Link from 'next/link';
import { fetchApi } from '../../../lib/api-client';
import type { ForecastSubfamiliaOutput } from '@shimano/shared';
import {
  Badge,
  Card,
  MetricCard,
  colors,
  radius,
  spacing,
  typography,
} from '../../../src/design-system';

/**
 * R24 P5.D — Detalle Forecast por slug subfamilia replicando legacy.
 *
 * Replica el pane legacy con MetricCards + tabla de puntos del
 * forecast. Grafico se difiere (solo Leaflet es dependencia externa
 * autorizada).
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
      <section
        style={{
          padding: spacing['3xl'],
          maxWidth: 720,
          margin: '0 auto',
          fontFamily: typography.fontFamily,
        }}
      >
        <Link
          href="/forecast"
          style={{ color: colors.primary, textDecoration: 'none' }}
        >
          ← Volver
        </Link>
        <h1 style={{ fontSize: typography.sizes.xl }}>Forecast · {slug}</h1>
        <p role="alert" style={{ color: colors.danger }}>
          No se pudo cargar ({result.error.error}
          {result.error.status > 0 ? ` · HTTP ${result.error.status}` : ''}).
        </p>
      </section>
    );
  }

  const data = result.data;
  const fmtPct = (n: number | null) =>
    n !== null ? `${(n * 100).toFixed(0)}%` : '—';

  return (
    <section
      data-testid="forecast-detail"
      style={{
        padding: spacing['3xl'],
        maxWidth: 1040,
        margin: '0 auto',
        fontFamily: typography.fontFamily,
      }}
    >
      <Link
        href="/forecast"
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
          {data.subfamiliaSlug}
        </div>
        <h1
          style={{
            fontSize: typography.sizes.xl,
            letterSpacing: typography.letterSpacing.tight,
            margin: `${spacing.sm} 0 0`,
          }}
        >
          {data.subfamilia}
        </h1>
        <div
          style={{
            display: 'flex',
            gap: spacing.base,
            marginTop: spacing.lg,
            flexWrap: 'wrap',
          }}
        >
          <Badge variant="info">{data.approach}</Badge>
          <Badge
            variant={
              data.metrics.wape !== null && data.metrics.wape < 0.3
                ? 'success'
                : data.metrics.wape !== null && data.metrics.wape < 0.5
                  ? 'warning'
                  : 'danger'
            }
          >
            WAPE {fmtPct(data.metrics.wape)}
          </Badge>
        </div>
      </header>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
          gap: spacing.xl,
          marginBottom: spacing['3xl'],
        }}
      >
        <MetricCard label="WAPE" value={fmtPct(data.metrics.wape)} />
        <MetricCard
          label="Bias"
          value={data.metrics.bias !== null ? data.metrics.bias.toFixed(2) : '—'}
        />
        <MetricCard
          label="MAE"
          value={data.metrics.mae !== null ? data.metrics.mae.toFixed(0) : '—'}
        />
        <MetricCard label="N_obs" value={data.metrics.nObs.toString()} />
        <MetricCard
          label="Horizon"
          value={`${data.config.horizon}m`}
          hint={`backtest ${data.config.backtestH ?? '—'} × ${data.config.backtestWindows ?? '—'}`}
        />
      </div>

      <Card title="Puntos de forecast" padded={false}>
        <table
          data-testid="forecast-points"
          style={{
            width: '100%',
            borderCollapse: 'collapse',
            fontFamily: typography.fontFamily,
          }}
        >
          <thead>
            <tr style={{ background: colors.bgSecondary }}>
              <th style={th}>Fecha</th>
              <th style={{ ...th, textAlign: 'right' }}>h</th>
              <th style={{ ...th, textAlign: 'right' }}>yHat</th>
              <th style={{ ...th, textAlign: 'right' }}>PI 80%</th>
              <th style={th}>Modelo</th>
              <th style={{ ...th, textAlign: 'right' }}>Alpha</th>
            </tr>
          </thead>
          <tbody>
            {data.forecast.map((p) => (
              <tr
                key={p.ds}
                style={{ borderBottom: `1px solid ${colors.border}` }}
              >
                <td style={td}>{p.ds}</td>
                <td
                  style={{
                    ...td,
                    textAlign: 'right',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {p.h}
                </td>
                <td
                  style={{
                    ...td,
                    textAlign: 'right',
                    fontVariantNumeric: 'tabular-nums',
                    fontWeight: typography.weights.semibold,
                  }}
                >
                  {p.yHat.toLocaleString('es-AR')}
                </td>
                <td
                  style={{
                    ...td,
                    textAlign: 'right',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {p.piLo !== null && p.piHi !== null
                    ? `${p.piLo.toLocaleString('es-AR')}–${p.piHi.toLocaleString('es-AR')}`
                    : '—'}
                </td>
                <td style={td}>{p.model}</td>
                <td
                  style={{
                    ...td,
                    textAlign: 'right',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {p.alpha !== null ? p.alpha.toFixed(2) : '—'}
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
