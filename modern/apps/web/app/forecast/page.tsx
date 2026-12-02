import Link from 'next/link';
import { fetchApi } from '../../lib/api-client';
import type { ForecastListResponse } from '@shimano/shared';
import {
  Badge,
  Card,
  MetricCard,
  colors,
  radius,
  spacing,
  typography,
} from '../../src/design-system';

/**
 * R24 P5.D — Forecast dashboard replicando legacy pane.
 *
 * Replica el pane legacy "/forecast" con:
 *   - Card con metadata de la corrida vigente + metricas (version, WAPE,
 *     cantidad subfamilias con WAPE<30%/<50%).
 *   - Tabla de subfamilias con Badge de calidad por WAPE.
 */
export default async function ForecastPage() {
  const result = await fetchApi<ForecastListResponse>('/forecast?limit=200');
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
        <h1 style={{ fontSize: typography.sizes.xl, margin: 0 }}>Forecast</h1>
        <p role="alert" style={{ color: colors.danger }}>
          No se pudo cargar el listado ({result.error.error}
          {result.error.status > 0 ? ` · HTTP ${result.error.status}` : ''}).
        </p>
        <p style={{ color: colors.textSecondary }}>
          Solo usuarios con rol <strong>admin</strong> pueden acceder a esta
          seccio&#769;n.
        </p>
      </section>
    );
  }

  const fmtPct = (n: number | null) =>
    n !== null ? `${(n * 100).toFixed(0)}%` : '—';

  return (
    <section
      data-testid="forecast-page"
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
          Forecast
        </h1>
        <p style={{ color: colors.textSecondary, margin: `${spacing.base} 0 0` }}>
          Prediccio&#769;n de demanda por subfamilia (pipeline Python v3).
        </p>
      </header>

      {result.data.run !== null ? (
        <div
          data-testid="forecast-metrics"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: spacing.xl,
            marginBottom: spacing['3xl'],
          }}
        >
          <MetricCard
            label="Version"
            value={result.data.run.versionId}
            hint={
              result.data.run.isCurrent ? 'Vigente' : 'Historica'
            }
            deltaVariant={result.data.run.isCurrent ? 'positive' : 'neutral'}
          />
          <MetricCard
            label="WAPE mediana"
            value={fmtPct(result.data.run.wapeMedian)}
          />
          <MetricCard
            label="Subfamilias"
            value={result.data.run.nSubfamilias.toString()}
          />
          <MetricCard
            label="Con WAPE < 30%"
            value={result.data.run.nWapeLt03.toString()}
            deltaVariant="positive"
          />
          <MetricCard
            label="Con WAPE < 50%"
            value={result.data.run.nWapeLt05.toString()}
          />
        </div>
      ) : (
        <Card>
          <p style={{ color: colors.textSecondary, margin: 0 }}>
            Sin corrida vigente. Ejecutar pipeline Python v3 primero.
          </p>
        </Card>
      )}

      <Card title="Subfamilias" padded={false}>
        <table
          data-testid="forecast-table"
          style={{
            width: '100%',
            borderCollapse: 'collapse',
            fontFamily: typography.fontFamily,
          }}
        >
          <thead>
            <tr style={{ background: colors.bgSecondary }}>
              <th style={th}>Subfamilia</th>
              <th style={th}>Enfoque</th>
              <th style={{ ...th, textAlign: 'right' }}>WAPE</th>
              <th style={{ ...th, textAlign: 'right' }}>Horizon</th>
              <th style={{ ...th, textAlign: 'right' }}>Puntos</th>
              <th style={th}>Calidad</th>
            </tr>
          </thead>
          <tbody>
            {result.data.data.map((f) => {
              let variant: 'success' | 'warning' | 'danger' | 'neutral' = 'neutral';
              let label = 'N/D';
              if (f.wape !== null) {
                if (f.wape < 0.3) {
                  variant = 'success';
                  label = 'BUENO';
                } else if (f.wape < 0.5) {
                  variant = 'warning';
                  label = 'ACEPTABLE';
                } else {
                  variant = 'danger';
                  label = 'POBRE';
                }
              }
              return (
                <tr
                  key={f.subfamiliaSlug}
                  data-testid={`forecast-row-${f.subfamiliaSlug}`}
                  style={{ borderBottom: `1px solid ${colors.border}` }}
                >
                  <td
                    style={{
                      ...td,
                      fontFamily: 'ui-monospace, Menlo, monospace',
                    }}
                  >
                    <Link
                      href={`/forecast/${f.subfamiliaSlug}`}
                      style={{ color: colors.primary }}
                    >
                      {f.subfamilia}
                    </Link>
                  </td>
                  <td style={td}>{f.approach}</td>
                  <td
                    style={{
                      ...td,
                      textAlign: 'right',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {fmtPct(f.wape)}
                  </td>
                  <td
                    style={{
                      ...td,
                      textAlign: 'right',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {f.horizon}
                  </td>
                  <td
                    style={{
                      ...td,
                      textAlign: 'right',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {f.nPoints}
                  </td>
                  <td style={td}>
                    <Badge variant={variant}>{label}</Badge>
                  </td>
                </tr>
              );
            })}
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
