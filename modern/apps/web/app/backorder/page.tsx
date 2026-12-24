import Link from 'next/link';
import type { BackorderRecord } from '@shimano/shared';
import { fetchApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  FilterPanel,
  Input,
  MetricCard,
  StatusBadge,
  Table,
  type TableColumn,
} from '../../src/design-system';

/**
 * R24 P5.C — /backorder replicando visual legacy sobre App Shell.
 *
 * El backend NO expone POST para crear BO manualmente: los BOs se
 * generan en el confirm del pedido cuando el stock no alcanza (split
 * 70/30). La "absorción" al reaparecer stock la hace el pipeline.
 *
 * Esta pantalla ofrece 2 modos:
 *   - ?pedidoId=  -> lista BO del pedido (cualquier rol con scope).
 *   - ?sku=       -> lista BO abiertos del SKU (admin-only).
 *
 * TTL 60d (R14 I8): el backend ya purga; acá solo mostramos edad.
 */

interface PageSearch {
  readonly pedidoId?: string;
  readonly sku?: string;
}

interface BoListResponse {
  readonly data: readonly BackorderRecord[];
  readonly total: number;
}

interface EnrichedBackorder extends BackorderRecord {
  readonly ageDays: number;
  readonly nearTTL: boolean;
}

export default async function BackorderPage({
  searchParams,
}: {
  readonly searchParams?: Promise<PageSearch>;
}) {
  const sp = (await searchParams) ?? {};
  const token = await getAuthToken();

  let records: readonly BackorderRecord[] = [];
  let err: { status: number; error: string; code?: string } | null = null;
  let mode: 'pedido' | 'sku' | null = null;

  if (sp.pedidoId) {
    mode = 'pedido';
    const r = await fetchApi<BoListResponse>(
      `/tx/backorder/pedido/${encodeURIComponent(sp.pedidoId)}`,
      { token },
    );
    if (r.ok) records = r.data.data;
    else err = r.error;
  } else if (sp.sku) {
    mode = 'sku';
    const r = await fetchApi<BoListResponse>(
      `/tx/backorder/sku/${encodeURIComponent(sp.sku.toUpperCase())}`,
      { token },
    );
    if (r.ok) records = r.data.data;
    else err = r.error;
  }

  if (err && err.status !== 404) {
    return (
      <section style={{ padding: '2rem', maxWidth: 1200, margin: '0 auto' }}>
        <h1 data-testid="backorder-heading">Backorder</h1>
        <ErrorState
          title="No pudimos cargar los backorders"
          description={`${err.error}${err.code ? ` [${err.code}]` : ''}`}
          data-testid="bo-error"
        />
      </section>
    );
  }

  const enriched: readonly EnrichedBackorder[] = records.map((b) => {
    // eslint-disable-next-line react-hooks/purity -- Server Component, se ejecuta una vez por request
    const ageMs = Date.now() - new Date(b.createdAt).getTime();
    const ageDays = Math.floor(ageMs / 86400000);
    return { ...b, ageDays, nearTTL: ageDays >= 50 };
  });

  const totalPendiente = enriched.reduce((acc, b) => acc + b.qtyPendiente, 0);
  const totalCumplido = enriched.reduce((acc, b) => acc + b.qtyCumplida, 0);
  const abiertos = enriched.filter((b) => b.resolvedAt === null).length;
  const nearTTL = enriched.filter((b) => b.nearTTL).length;

  const columns: readonly TableColumn<EnrichedBackorder>[] = [
    {
      key: 'id',
      header: 'ID',
      cell: (b) => <code style={{ fontSize: 11 }}>{b.id}</code>,
    },
    {
      key: 'pedido',
      header: 'Pedido',
      cell: (b) => (
        <Link
          href={`/pedidos/${encodeURIComponent(b.pedidoId)}`}
          style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12 }}
          data-testid={`bo-pedido-link-${b.id}`}
        >
          {b.pedidoId}
        </Link>
      ),
    },
    {
      key: 'sku',
      header: 'SKU',
      sortKey: (b) => b.sku,
      cell: (b) => <code style={{ fontSize: 12 }}>{b.sku}</code>,
    },
    {
      key: 'pend',
      header: 'Pendiente',
      align: 'right',
      sortKey: (b) => b.qtyPendiente,
      cell: (b) => <strong>{b.qtyPendiente}</strong>,
    },
    {
      key: 'cumpl',
      header: 'Cumplido',
      align: 'right',
      sortKey: (b) => b.qtyCumplida,
      cell: (b) => <span>{b.qtyCumplida}</span>,
    },
    {
      key: 'estado',
      header: 'Estado',
      cell: (b) => <StatusBadge status={b.resolvedAt ? 'invoiced' : 'BO'} />,
    },
    {
      key: 'creado',
      header: 'Creado',
      sortKey: (b) => b.createdAt,
      cell: (b) => (
        <span style={{ fontSize: 12, color: b.nearTTL ? '#9b1a13' : '#86868b' }}>
          {new Date(b.createdAt).toLocaleDateString('es-AR')} ({b.ageDays}d)
        </span>
      ),
    },
    {
      key: 'resuelto',
      header: 'Resuelto',
      cell: (b) => (
        <span style={{ fontSize: 12, color: '#86868b' }}>
          {b.resolvedAt ? new Date(b.resolvedAt).toLocaleDateString('es-AR') : '—'}
        </span>
      ),
    },
  ];

  return (
    <section style={{ padding: '2rem', maxWidth: 1200, margin: '0 auto' }}>
      <header style={{ marginBottom: 20 }}>
        <h1 data-testid="backorder-heading" style={{ margin: 0, fontSize: 26, letterSpacing: '-0.022em' }}>
          Backorder
        </h1>
        <p style={{ margin: '4px 0 0', color: '#86868b', fontSize: 14 }}>
          Líneas de pedido que no alcanzaron stock al confirmar. TTL 60d (purge
          automático). Al reaparecer stock, el pipeline las absorbe (campo{' '}
          <code>qtyCumplida</code>).
        </p>
      </header>

      {mode ? (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 16,
            marginBottom: 20,
          }}
        >
          <MetricCard label="Abiertos" value={abiertos} data-testid="bo-metric-abiertos" />
          <MetricCard
            label="Qty pendiente"
            value={totalPendiente}
            deltaVariant="negative"
            data-testid="bo-metric-pend"
          />
          <MetricCard
            label="Qty cumplida"
            value={totalCumplido}
            deltaVariant="positive"
            data-testid="bo-metric-cumpl"
          />
          <MetricCard
            label="Cerca TTL (≥50d)"
            value={nearTTL}
            deltaVariant={nearTTL > 0 ? 'negative' : 'neutral'}
            data-testid="bo-metric-near-ttl"
          />
        </div>
      ) : null}

      <form method="GET" action="/backorder" style={{ marginBottom: 20 }}>
        <FilterPanel
          title="Consultar backorders"
          data-testid="bo-filtros"
          actions={
            <div style={{ display: 'flex', gap: 8 }}>
              <Button type="submit" variant="primary" size="sm" data-testid="bo-btn-buscar">
                Buscar
              </Button>
              <Link
                href="/backorder"
                style={{ fontSize: 13, color: '#49A2DA', alignSelf: 'center' }}
                data-testid="bo-btn-limpiar"
              >
                Limpiar
              </Link>
            </div>
          }
        >
          <Input
            name="pedidoId"
            label="Por pedido"
            defaultValue={sp.pedidoId ?? ''}
            placeholder="pedido-123"
            data-testid="bo-filtro-pedido"
          />
          <Input
            name="sku"
            label="Por SKU (admin)"
            defaultValue={sp.sku ?? ''}
            placeholder="SKU-001"
            pattern="^[A-Z0-9\-]{3,32}$"
            data-testid="bo-filtro-sku"
            style={{ textTransform: 'uppercase' }}
          />
        </FilterPanel>
      </form>

      {mode === null ? (
        <EmptyState
          title="Consultá backorders"
          description="Ingresá un pedido o SKU en los filtros para ver sus backorders."
          data-testid="bo-prompt"
        />
      ) : err && err.status === 404 ? (
        <EmptyState
          title="Sin backorders"
          description="El filtro no devolvió resultados."
          data-testid="bo-empty-404"
        />
      ) : records.length === 0 ? (
        <EmptyState
          title="Sin backorders abiertos"
          description="El pedido / SKU consultado no tiene líneas en espera de stock."
          data-testid="bo-empty"
        />
      ) : (
        <>
          <p style={{ color: '#86868b', fontSize: 13, margin: '0 0 8px' }}>
            <strong>{records.length}</strong> registros.
          </p>
          <Card padded={false} data-testid="bo-card">
            <Table<EnrichedBackorder>
              rows={enriched}
              columns={columns}
              getRowKey={(b) => b.id}
              sortable
              caption="Lista de backorders"
              data-testid="bo-table"
            />
          </Card>
          <Card
            data-testid="bo-info-split"
            style={{
              background: '#e8f3fc',
              borderColor: '#2378b2',
              color: '#2378b2',
              marginTop: 16,
            }}
            padded={false}
          >
            <div style={{ padding: 12, fontSize: 13 }}>
              ℹ El split de línea (p. ej. 70 confirmed + 30 BO) ocurre en POST
              /tx/pedidos/:id/confirm cuando el stock disponible es menor a la
              cantidad pedida. No se crea BO manualmente desde esta pantalla.
            </div>
          </Card>
        </>
      )}
    </section>
  );
}
