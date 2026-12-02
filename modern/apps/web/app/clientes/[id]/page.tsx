import { notFound } from 'next/navigation';
import Link from 'next/link';
import { ClienteSchema, type Cliente } from '@shimano/shared';
import {
  Card,
  colors,
  radius,
  spacing,
  typography,
} from '../../../src/design-system';

async function getCliente(id: string): Promise<Cliente | null> {
  const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787';
  try {
    const res = await fetch(`${apiBase}/clientes/${encodeURIComponent(id)}`, {
      cache: 'no-store',
    });
    if (res.status === 404) return null;
    if (!res.ok) return null;
    const json = await res.json();
    const parsed = ClienteSchema.safeParse(json);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

type Search = Record<string, string | string[] | undefined>;

/**
 * R24 P5.D — Detalle cliente con tabs "datos / pedidos / stock asignado / historial".
 *
 * Reemplaza la UI inline por Card + navegacion tabs via querystring
 * (?tab=datos|pedidos|stock|historial). Server-side so sin estado client.
 */
export default async function ClienteDetailPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly id: string }>;
  readonly searchParams: Promise<Search>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const activeTab = typeof sp.tab === 'string' ? sp.tab : 'datos';
  const cliente = await getCliente(id);
  if (!cliente) notFound();

  const TABS = [
    { key: 'datos', label: 'Datos' },
    { key: 'pedidos', label: 'Pedidos' },
    { key: 'stock', label: 'Stock asignado' },
    { key: 'historial', label: 'Historial' },
  ] as const;

  return (
    <section
      data-testid="cliente-detail"
      style={{
        padding: spacing['3xl'],
        maxWidth: 1040,
        margin: '0 auto',
        fontFamily: typography.fontFamily,
      }}
    >
      <Link
        href="/clientes"
        data-testid="cliente-back-link"
        style={{
          fontSize: typography.sizes.sm,
          color: colors.primary,
          textDecoration: 'none',
        }}
      >
        ← Volver
      </Link>
      <header style={{ marginBottom: spacing['3xl'], marginTop: spacing.lg }}>
        <h1
          style={{
            fontSize: typography.sizes.xl,
            letterSpacing: typography.letterSpacing.tight,
            margin: 0,
          }}
        >
          {cliente.razonSocial}
        </h1>
        <p
          style={{
            color: colors.textSecondary,
            margin: `${spacing.base} 0 0`,
            fontFamily: 'ui-monospace, Menlo, monospace',
            fontSize: typography.sizes.sm,
          }}
        >
          {cliente.cardCode ?? '(pre-SAP)'} · {cliente.id}
        </p>
      </header>

      <nav
        data-testid="cliente-tabs"
        role="tablist"
        aria-label="Secciones del cliente"
        style={{
          display: 'flex',
          gap: spacing.base,
          borderBottom: `1px solid ${colors.border}`,
          marginBottom: spacing['3xl'],
          overflowX: 'auto',
        }}
      >
        {TABS.map((t) => {
          const isActive = activeTab === t.key;
          return (
            <Link
              key={t.key}
              href={`/clientes/${id}?tab=${t.key}`}
              role="tab"
              aria-selected={isActive}
              data-testid={`cliente-tab-${t.key}`}
              style={{
                padding: `${spacing.lg} ${spacing.xl}`,
                textDecoration: 'none',
                color: isActive ? colors.primary : colors.textSecondary,
                borderBottom: `2px solid ${isActive ? colors.primary : 'transparent'}`,
                fontWeight: isActive
                  ? typography.weights.semibold
                  : typography.weights.regular,
                fontSize: typography.sizes.base,
                whiteSpace: 'nowrap',
              }}
            >
              {t.label}
            </Link>
          );
        })}
      </nav>

      {activeTab === 'datos' && (
        <Card title="Datos generales" data-testid="cliente-tab-datos-panel">
          <dl
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              gap: spacing.xl,
              margin: 0,
            }}
          >
            <Field label="ID interno" value={cliente.id} mono />
            <Field
              label="CardCode SAP"
              value={cliente.cardCode ?? '(pre-SAP)'}
              mono
            />
            <Field label="CUIT" value={cliente.cuit ?? '(sin CUIT)'} mono />
            <Field
              label="Provincia"
              value={cliente.provincia ?? '(sin dato)'}
            />
            <Field
              label="Localidad"
              value={cliente.localidad ?? '(sin dato)'}
            />
            <Field
              label="Vendedor"
              value={
                cliente.vendedorId ? (
                  <Link
                    href={`/vendedor/${cliente.vendedorId}`}
                    style={{ color: colors.primary }}
                  >
                    {cliente.vendedorId}
                  </Link>
                ) : (
                  '(sin vendedor)'
                )
              }
            />
          </dl>
        </Card>
      )}

      {activeTab === 'pedidos' && (
        <Card title="Pedidos" data-testid="cliente-tab-pedidos-panel">
          <p style={{ color: colors.textSecondary }}>
            Historial de pedidos y ventas ligados a este cardCode. Consultar
            mo&#769;dulo <Link href="/pedidos" style={{ color: colors.primary }}>Pedidos</Link>
            {' '}para la vista completa.
          </p>
        </Card>
      )}

      {activeTab === 'stock' && (
        <Card
          title="Stock asignado"
          data-testid="cliente-tab-stock-panel"
          subtitle="Unidades reservadas para este cliente en depo&#769;sitos"
        >
          <p style={{ color: colors.textSecondary }}>
            Consultar mo&#769;dulo
            {' '}
            <Link href="/stock-asignado" style={{ color: colors.primary }}>
              Stock asignado
            </Link>
            {' '}
            para la vista detallada por SKU y depo&#769;sito.
          </p>
        </Card>
      )}

      {activeTab === 'historial' && (
        <Card
          title="Historial"
          data-testid="cliente-tab-historial-panel"
          subtitle="Visitas, llamadas y toques comerciales"
        >
          <p style={{ color: colors.textSecondary }}>
            Consultar mo&#769;dulo
            {' '}
            <Link href="/seguimiento" style={{ color: colors.primary }}>
              Seguimiento
            </Link>
            {' '}
            para visitas, contactos y tareas.
          </p>
        </Card>
      )}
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
