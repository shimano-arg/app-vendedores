import Link from 'next/link';
import { fetchApi } from '../../../lib/api-client';
import type { BuyerStats } from '@shimano/shared';
import {
  Card,
  MetricCard,
  colors,
  radius,
  spacing,
  typography,
} from '../../../src/design-system';

/**
 * R24 P5.D — Detalle Buyer por cardCode replicando legacy.
 *
 * Replica el pane buyer-detail del legacy con:
 *   - Header con cardName + ubicacio&#769;n + CardCode.
 *   - Tabs por ventana (3/6/12/24m) selectors.
 *   - Grid de MetricCards por ventana.
 *   - Top SKUs como lista ordenada.
 */
export default async function BuyerDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ cardCode: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { cardCode } = await params;
  const sp = await searchParams;
  const activeWindow =
    typeof sp.w === 'string' ? Number.parseInt(sp.w, 10) : 24;

  const result = await fetchApi<BuyerStats>(
    `/buyer/${encodeURIComponent(cardCode)}`,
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
        <h1 style={{ fontSize: typography.sizes.xl, margin: 0 }}>
          Comprador · {cardCode}
        </h1>
        <p role="alert" style={{ color: colors.danger }}>
          No se pudo cargar ({result.error.error}
          {result.error.status > 0 ? ` · HTTP ${result.error.status}` : ''}).
        </p>
      </section>
    );
  }

  const data = result.data;
  const fmtArs = (n: number) =>
    `$ ${n.toLocaleString('es-AR', { maximumFractionDigits: 0 })}`;

  const availableWindows = data.windows.map((w) => w.windowMonths);
  const current = data.windows.find((w) => w.windowMonths === activeWindow) ??
    data.windows[0];

  return (
    <section
      data-testid="buyer-detail"
      style={{
        padding: spacing['3xl'],
        maxWidth: 1040,
        margin: '0 auto',
        fontFamily: typography.fontFamily,
      }}
    >
      <Link
        href="/buyer"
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
          {data.cardCode}
        </div>
        <h1
          style={{
            fontSize: typography.sizes.xl,
            letterSpacing: typography.letterSpacing.tight,
            margin: `${spacing.sm} 0 0`,
          }}
        >
          {data.cardName ?? '—'}
        </h1>
        <p style={{ color: colors.textSecondary, margin: `${spacing.base} 0 0` }}>
          {data.provincia ?? '—'} / {data.localidad ?? '—'}
        </p>
      </header>

      <nav
        role="tablist"
        aria-label="Ventana de analisis"
        data-testid="buyer-window-tabs"
        style={{
          display: 'flex',
          gap: spacing.base,
          marginBottom: spacing['3xl'],
          overflowX: 'auto',
        }}
      >
        {availableWindows.map((w) => {
          const active = current && current.windowMonths === w;
          return (
            <Link
              key={w}
              role="tab"
              aria-selected={active}
              href={`/buyer/${cardCode}?w=${w}`}
              data-testid={`buyer-window-${w}`}
              style={{
                padding: `${spacing.base} ${spacing.xl}`,
                borderRadius: radius.pill,
                background: active ? colors.primary : colors.bgSecondary,
                color: active ? '#fff' : colors.textSecondary,
                textDecoration: 'none',
                fontSize: typography.sizes.sm,
                fontWeight: typography.weights.semibold,
              }}
            >
              {w} meses
            </Link>
          );
        })}
      </nav>

      {current ? (
        <>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
              gap: spacing.xl,
              marginBottom: spacing['3xl'],
            }}
          >
            <MetricCard
              label="Monto neto"
              value={fmtArs(current.montoTotal)}
              hint={`Bruto ${fmtArs(current.montoBruto)}`}
            />
            <MetricCard
              label="Facturas"
              value={current.facturasCount.toString()}
            />
            <MetricCard
              label="Promedio"
              value={fmtArs(current.montoPromedio)}
            />
            <MetricCard
              label="Ultima compra"
              value={current.ultimaCompra ?? '—'}
              hint={
                current.diasDesdeUltima !== null
                  ? `${current.diasDesdeUltima} dias`
                  : undefined
              }
            />
            <MetricCard
              label="Frecuencia"
              value={
                current.frecuenciaDias !== null
                  ? `${current.frecuenciaDias.toFixed(0)}d`
                  : '—'
              }
              hint={`${current.facturasPorMes.toFixed(1)} /mes`}
            />
            <MetricCard
              label="Notas de credito"
              value={current.notasCreditoCount.toString()}
              hint={fmtArs(current.notasCreditoArs)}
              deltaVariant={current.notasCreditoCount > 0 ? 'negative' : 'neutral'}
            />
          </div>

          {current.topSkus.length > 0 && (
            <Card title={`Top SKUs ${current.windowMonths}m`} padded={false}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ background: colors.bgSecondary }}>
                    <th style={th}>SKU</th>
                    <th style={th}>Nombre</th>
                    <th style={{ ...th, textAlign: 'right' }}>Qty</th>
                    <th style={{ ...th, textAlign: 'right' }}>Monto</th>
                    <th style={{ ...th, textAlign: 'right' }}>% monto</th>
                  </tr>
                </thead>
                <tbody>
                  {current.topSkus.slice(0, 20).map((s) => (
                    <tr
                      key={s.sku}
                      style={{ borderBottom: `1px solid ${colors.border}` }}
                    >
                      <td
                        style={{
                          ...td,
                          fontFamily: 'ui-monospace, Menlo, monospace',
                        }}
                      >
                        <Link
                          href={`/productos/${s.sku}`}
                          style={{ color: colors.primary }}
                        >
                          {s.sku}
                        </Link>
                      </td>
                      <td style={td}>{s.nombre}</td>
                      <td
                        style={{
                          ...td,
                          textAlign: 'right',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {s.qty}
                      </td>
                      <td
                        style={{
                          ...td,
                          textAlign: 'right',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {fmtArs(s.monto)}
                      </td>
                      <td
                        style={{
                          ...td,
                          textAlign: 'right',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {s.pctMonto.toFixed(1)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
        </>
      ) : (
        <p style={{ color: colors.textSecondary }}>Sin ventanas disponibles.</p>
      )}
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
