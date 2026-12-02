import Link from 'next/link';
import { fetchApi } from '../../lib/api-client';
import type { BuyerListResponse } from '@shimano/shared';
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
 * R24 P5.D — Dashboard Buyer (comprador) replicando legacy pane.
 *
 * Replica el pane legacy con:
 *   - Fila de MetricCard (clientes activos, ventas 24m, promedio, etc).
 *   - Tabla de clientes con badge por frecuencia de compra.
 */
export default async function BuyerPage() {
  const result = await fetchApi<BuyerListResponse>('/buyer?limit=100');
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
        <h1 style={{ fontSize: typography.sizes.xl, margin: 0 }}>Comprador</h1>
        <p role="alert" style={{ color: colors.danger }}>
          No se pudo cargar el listado ({result.error.error}
          {result.error.status > 0 ? ` · HTTP ${result.error.status}` : ''}).
        </p>
      </section>
    );
  }

  const fmtArs = (n: number) =>
    `$ ${n.toLocaleString('es-AR', { maximumFractionDigits: 0 })}`;
  const totalMonto = result.data.data.reduce(
    (acc, b) => acc + b.montoTotal24m,
    0,
  );
  const totalFacturas = result.data.data.reduce(
    (acc, b) => acc + b.facturasCount24m,
    0,
  );
  const activos = result.data.data.filter(
    (b) => b.diasDesdeUltima !== null && b.diasDesdeUltima <= 90,
  ).length;
  const promedioMonto = result.data.data.length
    ? totalMonto / result.data.data.length
    : 0;

  return (
    <section
      data-testid="buyer-page"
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
          Comprador
        </h1>
        <p style={{ color: colors.textSecondary, margin: `${spacing.base} 0 0` }}>
          Metricas de compra por cliente (ventana 24 meses, netos de NC).
        </p>
      </header>

      <div
        data-testid="buyer-metrics"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
          gap: spacing.xl,
          marginBottom: spacing['3xl'],
        }}
      >
        <MetricCard
          label="Clientes"
          value={result.data.total.toString()}
          hint="En cartera"
        />
        <MetricCard
          label="Activos 90d"
          value={activos.toString()}
          deltaVariant="positive"
        />
        <MetricCard
          label="Ventas 24m"
          value={fmtArs(totalMonto)}
        />
        <MetricCard
          label="Facturas 24m"
          value={totalFacturas.toLocaleString('es-AR')}
        />
        <MetricCard
          label="Promedio cliente"
          value={fmtArs(promedioMonto)}
        />
      </div>

      <Card padded={false}>
        <table
          data-testid="buyer-table"
          style={{
            width: '100%',
            borderCollapse: 'collapse',
            fontFamily: typography.fontFamily,
          }}
        >
          <thead>
            <tr style={{ background: colors.bgSecondary }}>
              <th style={th}>Card code</th>
              <th style={th}>Nombre</th>
              <th style={th}>Provincia</th>
              <th style={{ ...th, textAlign: 'right' }}>Monto 24m</th>
              <th style={{ ...th, textAlign: 'right' }}>Facturas</th>
              <th style={th}>Ultima compra</th>
              <th style={{ ...th, textAlign: 'right' }}>Dias s/compra</th>
              <th style={th}>Estado</th>
            </tr>
          </thead>
          <tbody>
            {result.data.data.map((b) => {
              const dias = b.diasDesdeUltima;
              let variant: 'success' | 'warning' | 'danger' | 'neutral' = 'neutral';
              let label = 'SIN DATO';
              if (dias !== null) {
                if (dias <= 30) {
                  variant = 'success';
                  label = 'ACTIVO';
                } else if (dias <= 90) {
                  variant = 'warning';
                  label = 'EN RIESGO';
                } else {
                  variant = 'danger';
                  label = 'DORMIDO';
                }
              }
              return (
                <tr
                  key={b.cardCode}
                  data-testid={`buyer-row-${b.cardCode}`}
                  style={{ borderBottom: `1px solid ${colors.border}` }}
                >
                  <td
                    style={{
                      ...td,
                      fontFamily: 'ui-monospace, Menlo, monospace',
                    }}
                  >
                    <Link
                      href={`/buyer/${b.cardCode}`}
                      style={{ color: colors.primary }}
                    >
                      {b.cardCode}
                    </Link>
                  </td>
                  <td style={td}>{b.cardName ?? '—'}</td>
                  <td style={td}>{b.provincia ?? '—'}</td>
                  <td
                    style={{
                      ...td,
                      textAlign: 'right',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {fmtArs(b.montoTotal24m)}
                  </td>
                  <td
                    style={{
                      ...td,
                      textAlign: 'right',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {b.facturasCount24m}
                  </td>
                  <td style={td}>{b.ultimaCompra ?? '—'}</td>
                  <td
                    style={{
                      ...td,
                      textAlign: 'right',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {dias ?? '—'}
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
