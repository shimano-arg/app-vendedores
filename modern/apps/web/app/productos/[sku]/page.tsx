import { notFound } from 'next/navigation';
import Link from 'next/link';
import { ProductoSchema, type Producto } from '@shimano/shared';
import {
  Badge,
  Card,
  colors,
  radius,
  spacing,
  typography,
} from '../../../src/design-system';

async function getProducto(sku: string): Promise<Producto | null> {
  const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787';
  try {
    const res = await fetch(`${apiBase}/productos/${encodeURIComponent(sku)}`, {
      cache: 'no-store',
    });
    if (res.status === 404) return null;
    if (!res.ok) return null;
    const json = await res.json();
    const parsed = ProductoSchema.safeParse(json);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * R24 P5.D — Detalle producto con cards para specs, stock y precios.
 *
 * El layout replica el pane legacy: header con SKU + nombre + estado,
 * grid de 3 cards (especificaciones / stock por depo&#769;sito /
 * precios por lista). Los dos ultimos son placeholders hasta que
 * existan endpoints dedicados (R24 P6+).
 */
export default async function ProductoDetailPage({
  params,
}: {
  readonly params: Promise<{ readonly sku: string }>;
}) {
  const { sku } = await params;
  const producto = await getProducto(sku);
  if (!producto) notFound();

  const fmtPrecio = (n: number, moneda: string) =>
    `${moneda === 'USD' ? 'US$' : '$'} ${n.toLocaleString('es-AR', {
      maximumFractionDigits: 0,
    })}`;

  return (
    <section
      data-testid="producto-detail"
      style={{
        padding: spacing['3xl'],
        maxWidth: 1040,
        margin: '0 auto',
        fontFamily: typography.fontFamily,
      }}
    >
      <Link
        href="/productos"
        data-testid="producto-back-link"
        style={{
          fontSize: typography.sizes.sm,
          color: colors.primary,
          textDecoration: 'none',
        }}
      >
        ← Volver al catalogo
      </Link>
      <header style={{ marginTop: spacing.lg, marginBottom: spacing['3xl'] }}>
        <div
          style={{
            fontSize: typography.sizes.sm,
            fontFamily: 'ui-monospace, Menlo, monospace',
            color: colors.textSecondary,
          }}
        >
          {producto.sku}
        </div>
        <h1
          style={{
            fontSize: typography.sizes.xl,
            letterSpacing: typography.letterSpacing.tight,
            margin: `${spacing.sm} 0 0`,
          }}
        >
          {producto.nombre}
        </h1>
        <div
          style={{
            display: 'flex',
            gap: spacing.base,
            flexWrap: 'wrap',
            marginTop: spacing.lg,
          }}
        >
          {producto.marca ? (
            <Badge variant={producto.marca === 'BIKE' ? 'success' : 'info'}>
              {producto.marca}
            </Badge>
          ) : null}
          {producto.familia ? <Badge variant="neutral">{producto.familia}</Badge> : null}
          {producto.subfamilia ? (
            <Badge variant="neutral">{producto.subfamilia}</Badge>
          ) : null}
          <Badge variant={producto.activo ? 'success' : 'danger'}>
            {producto.activo ? 'ACTIVO' : 'DISCONTINUADO'}
          </Badge>
        </div>
      </header>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
          gap: spacing.xl,
        }}
      >
        <Card title="Especificaciones" data-testid="producto-specs-card">
          <dl style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: spacing.lg }}>
            <Field label="SKU" value={producto.sku} mono />
            <Field label="Marca" value={producto.marca ?? '(sin marca)'} />
            <Field
              label="Familia"
              value={producto.familia ?? '(sin familia)'}
            />
            <Field
              label="Subfamilia"
              value={producto.subfamilia ?? '(sin dato)'}
            />
            <Field
              label="Estado"
              value={producto.activo ? 'Activo' : 'Discontinuado'}
            />
          </dl>
        </Card>

        <Card
          title="Precios"
          subtitle="Lista vigente"
          data-testid="producto-precios-card"
        >
          <div
            style={{
              fontSize: typography.sizes.xl,
              fontWeight: typography.weights.bold,
              color: colors.text,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {fmtPrecio(producto.precioLista, producto.moneda)}
          </div>
          <div
            style={{
              marginTop: spacing.base,
              fontSize: typography.sizes.sm,
              color: colors.textSecondary,
            }}
          >
            Moneda: {producto.moneda}
          </div>
          <div
            style={{
              marginTop: spacing.lg,
              padding: spacing.lg,
              background: colors.bgSecondary,
              borderRadius: radius.sm,
              fontSize: typography.sizes.sm,
              color: colors.textSecondary,
            }}
          >
            Listas 1-7 (Pesca) y 11 (Bike) se consultan en el pane{' '}
            <Link href="/pedidos" style={{ color: colors.primary }}>
              Pedidos
            </Link>{' '}
            segu&#769;n contexto del cliente.
          </div>
        </Card>

        <Card
          title="Stock por depo&#769;sito"
          subtitle="Libre y asignado"
          data-testid="producto-stock-card"
        >
          <p style={{ color: colors.textSecondary, margin: 0 }}>
            Consultar
            {' '}
            <Link href="/stock-asignado" style={{ color: colors.primary }}>
              Stock asignado
            </Link>
            {' '}
            para la vista por depo&#769;sito (SAR dep 1 libre vs reparto,
            dep 11+12 tra&#769;nsito).
          </p>
        </Card>
      </div>
    </section>
  );
}

function Field({
  label,
  value,
  mono = false,
}: {
  readonly label: string;
  readonly value: React.ReactNode;
  readonly mono?: boolean;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <dt
        style={{
          fontSize: typography.sizes.sm,
          color: colors.textSecondary,
          fontWeight: typography.weights.semibold,
          textTransform: 'uppercase',
          letterSpacing: typography.letterSpacing.wide,
        }}
      >
        {label}
      </dt>
      <dd
        style={{
          margin: 0,
          fontSize: typography.sizes.base,
          color: colors.text,
          fontFamily: mono ? 'ui-monospace, Menlo, monospace' : typography.fontFamily,
        }}
      >
        {value}
      </dd>
    </div>
  );
}
