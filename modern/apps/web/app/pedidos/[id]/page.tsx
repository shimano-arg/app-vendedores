import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Pedido, AsigRecord, BackorderRecord } from '@shimano/shared';
import { fetchApi } from '../../../lib/api-client';
import { getAuthToken } from '../../../lib/auth-token';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  MetricCard,
  StatusBadge,
  Table,
  type TableColumn,
} from '../../../src/design-system';
import { confirmPedidoAction, cancelPedidoAction } from '../actions';

/**
 * R24 P5.C — /pedidos/[id] replicando visual legacy sobre App Shell.
 * Muestra: header con metadata + KPIs, tabla de líneas, ASIG, BO.
 * Transiciones: confirmar / cancelar vía Server Actions. Confirm via
 * modal dedicado en `./ConfirmPedidoModal` (client component).
 */

interface PageParams {
  readonly id: string;
}
interface PageSearch {
  readonly flash?: string;
  readonly flash_code?: string;
}

interface AsigListResponse {
  readonly data: readonly AsigRecord[];
  readonly total: number;
}
interface BoListResponse {
  readonly data: readonly BackorderRecord[];
  readonly total: number;
}

interface PedidoLineaView {
  readonly sku: string;
  readonly cantidad: number;
  readonly precioUnitario: number;
  readonly origen?: string;
}

export default async function PedidoDetailPage({
  params,
  searchParams,
}: {
  readonly params: Promise<PageParams>;
  readonly searchParams?: Promise<PageSearch>;
}) {
  const { id } = await params;
  const sp = (await searchParams) ?? {};
  const token = await getAuthToken();

  const pedidoResult = await fetchApi<Pedido>(`/tx/pedidos/${encodeURIComponent(id)}`, { token });
  if (!pedidoResult.ok) {
    return (
      <section style={{ padding: '2rem', maxWidth: 1100, margin: '0 auto' }}>
        <h1 data-testid="pedido-detail-heading">Pedido {id}</h1>
        <ErrorState
          title="No pudimos cargar el pedido"
          description={`${pedidoResult.error.error}${pedidoResult.error.code ? ` [${pedidoResult.error.code}]` : ''}`}
          data-testid="pedido-detail-error"
        />
      </section>
    );
  }
  const pedido = pedidoResult.data;

  const [asigResult, boResult] = await Promise.all([
    fetchApi<AsigListResponse>(`/tx/asig/pedido/${encodeURIComponent(id)}`, { token }),
    fetchApi<BoListResponse>(`/tx/backorder/pedido/${encodeURIComponent(id)}`, { token }),
  ]);

  async function confirmSubmit(): Promise<void> {
    'use server';
    const r = await confirmPedidoAction(id);
    if (!r.ok) {
      redirect(
        `/pedidos/${encodeURIComponent(id)}?flash=${encodeURIComponent(r.error)}&flash_code=${encodeURIComponent(r.code ?? '')}`,
      );
    }
    redirect(`/pedidos?flash=confirmed`);
  }

  async function cancelSubmit(): Promise<void> {
    'use server';
    const r = await cancelPedidoAction(id);
    if (!r.ok) {
      redirect(
        `/pedidos/${encodeURIComponent(id)}?flash=${encodeURIComponent(r.error)}&flash_code=${encodeURIComponent(r.code ?? '')}`,
      );
    }
    redirect(`/pedidos?flash=cancelled`);
  }

  const canConfirm = pedido.state === 'pending' || pedido.state === 'draft';
  const canCancel = pedido.state !== 'cancelled' && pedido.state !== 'invoiced';
  const canEdit = pedido.state === 'draft' || pedido.state === 'pending';
  const total = pedido.lineas.reduce((acc, l) => acc + l.precioUnitario * l.cantidad, 0);

  const lineaColumns: readonly TableColumn<PedidoLineaView>[] = [
    {
      key: 'sku',
      header: 'SKU',
      cell: (l) => <code style={{ fontSize: 12 }}>{l.sku}</code>,
    },
    { key: 'cantidad', header: 'Cant.', align: 'right', cell: (l) => <span>{l.cantidad}</span> },
    {
      key: 'precio',
      header: 'P. unit.',
      align: 'right',
      cell: (l) => (
        <span style={{ fontVariantNumeric: 'tabular-nums' }}>
          $ {l.precioUnitario.toLocaleString('es-AR')}
        </span>
      ),
    },
    {
      key: 'subtotal',
      header: 'Subtotal',
      align: 'right',
      cell: (l) => (
        <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
          $ {(l.precioUnitario * l.cantidad).toLocaleString('es-AR')}
        </strong>
      ),
    },
    {
      key: 'origen',
      header: 'Origen',
      cell: (l) => <span style={{ fontSize: 12, color: '#86868b' }}>{l.origen ?? 'app'}</span>,
    },
  ];

  return (
    <section style={{ padding: '2rem', maxWidth: 1200, margin: '0 auto' }}>
      <nav style={{ fontSize: 13, marginBottom: 12 }}>
        <Link href="/pedidos" style={{ color: '#49A2DA' }}>
          Pedidos
        </Link>
        <span style={{ color: '#86868b' }}> · </span>
        <span>{pedido.id}</span>
      </nav>

      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 16,
          marginBottom: 20,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h1
            data-testid="pedido-detail-heading"
            style={{ margin: 0, fontSize: 26, letterSpacing: '-0.022em' }}
          >
            Pedido <code style={{ fontSize: 22 }}>{pedido.id}</code>
          </h1>
          <div style={{ marginTop: 4 }}>
            <StatusBadge status={pedido.state} data-testid="pedido-state-badge" />
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {canEdit ? (
            <Link
              href={`/pedidos/${encodeURIComponent(pedido.id)}/editar`}
              style={{ textDecoration: 'none' }}
            >
              <Button variant="secondary" size="md" data-testid="btn-editar">
                Editar
              </Button>
            </Link>
          ) : null}
          {canConfirm ? (
            <form action={confirmSubmit} style={{ display: 'inline' }}>
              <Button type="submit" variant="primary" size="md" data-testid="btn-confirmar">
                ✓ Confirmar
              </Button>
            </form>
          ) : null}
          {canCancel ? (
            <form action={cancelSubmit} style={{ display: 'inline' }}>
              <Button type="submit" variant="destructive" size="md" data-testid="btn-cancelar">
                Cancelar
              </Button>
            </form>
          ) : null}
        </div>
      </header>

      {sp.flash ? (
        <Card
          data-testid="pedido-detail-flash-err"
          style={{ background: '#fde5e4', borderColor: '#9b1a13', color: '#9b1a13', marginBottom: 16 }}
          padded={false}
        >
          <div style={{ padding: 12 }}>
            ⊗ No se pudo completar la acción: {sp.flash}
            {sp.flash_code ? ` (${sp.flash_code})` : ''}
          </div>
        </Card>
      ) : null}

      {/* Metadata del pedido como MetricCards. */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: 16,
          marginBottom: 20,
        }}
      >
        <MetricCard label="Cliente" value={pedido.clienteId} data-testid="kv-cliente" />
        <MetricCard label="Vendedor" value={pedido.vendedorId} data-testid="kv-vendedor" />
        <MetricCard
          label="Total"
          value={`$ ${total.toLocaleString('es-AR')}`}
          data-testid="kv-total"
        />
        <MetricCard
          label="Creado"
          value={new Date(pedido.createdAt).toLocaleDateString('es-AR')}
          hint={new Date(pedido.createdAt).toLocaleTimeString('es-AR')}
          data-testid="kv-creado"
        />
        {pedido.docNum !== undefined ? (
          <MetricCard label="SAP DocNum" value={String(pedido.docNum)} data-testid="kv-docnum" />
        ) : null}
      </div>

      {/* Líneas del pedido */}
      <h2 style={{ fontSize: 18, letterSpacing: '-0.022em', margin: '24px 0 12px' }}>
        Líneas ({pedido.lineas.length})
      </h2>
      <Card padded={false} data-testid="pedido-lineas-card">
        <Table<PedidoLineaView>
          rows={pedido.lineas as readonly PedidoLineaView[]}
          columns={lineaColumns}
          getRowKey={(l, i) => `${l.sku}-${i}`}
          caption="Líneas del pedido"
          data-testid="pedido-lineas-table"
          empty={
            <div style={{ padding: 24 }}>
              <EmptyState title="Sin líneas" description="Este pedido no tiene ítems." />
            </div>
          }
        />
      </Card>

      {/* ASIG */}
      <h2 style={{ fontSize: 18, letterSpacing: '-0.022em', margin: '28px 0 12px' }}>
        Stock Asignado (ASIG)
      </h2>
      {asigResult.ok ? (
        asigResult.data.data.length === 0 ? (
          <EmptyState
            title="Sin ASIG"
            description="No hay stock asignado para este pedido todavía."
            data-testid="asig-empty"
          />
        ) : (
          <Card padded={false} data-testid="asig-card">
            <Table<AsigRecord>
              rows={asigResult.data.data}
              getRowKey={(a) => a.id}
              columns={[
                {
                  key: 'id',
                  header: 'ID',
                  cell: (a) => <code style={{ fontSize: 11 }}>{a.id}</code>,
                },
                {
                  key: 'sku',
                  header: 'SKU',
                  cell: (a) => <code style={{ fontSize: 12 }}>{a.sku}</code>,
                },
                { key: 'deposito', header: 'Dep.', cell: (a) => <span>{a.deposito}</span> },
                {
                  key: 'asign',
                  header: 'Asign.',
                  align: 'right',
                  cell: (a) => <span>{a.qtyAsignada}</span>,
                },
                {
                  key: 'entreg',
                  header: 'Entreg.',
                  align: 'right',
                  cell: (a) => <span>{a.qtyEntregada}</span>,
                },
                {
                  key: 'estado',
                  header: 'Estado',
                  cell: (a) => (
                    <StatusBadge status={a.releasedAt ? 'cancelled' : 'ASIG'} />
                  ),
                },
              ]}
            />
          </Card>
        )
      ) : (
        <ErrorState title="ASIG no disponible" description={asigResult.error.error} />
      )}

      {/* Backorders */}
      <h2 style={{ fontSize: 18, letterSpacing: '-0.022em', margin: '28px 0 12px' }}>
        Backorders
      </h2>
      {boResult.ok ? (
        boResult.data.data.length === 0 ? (
          <EmptyState
            title="Sin backorders"
            description="Este pedido no tiene líneas en espera de stock."
            data-testid="bo-empty"
          />
        ) : (
          <Card padded={false} data-testid="bo-card">
            <Table<BackorderRecord>
              rows={boResult.data.data}
              getRowKey={(b) => b.id}
              columns={[
                {
                  key: 'sku',
                  header: 'SKU',
                  cell: (b) => <code style={{ fontSize: 12 }}>{b.sku}</code>,
                },
                {
                  key: 'pend',
                  header: 'Pendiente',
                  align: 'right',
                  cell: (b) => <strong>{b.qtyPendiente}</strong>,
                },
                {
                  key: 'cumpl',
                  header: 'Cumplido',
                  align: 'right',
                  cell: (b) => <span>{b.qtyCumplida}</span>,
                },
                {
                  key: 'estado',
                  header: 'Estado',
                  cell: (b) => <StatusBadge status={b.resolvedAt ? 'invoiced' : 'BO'} />,
                },
              ]}
            />
          </Card>
        )
      ) : (
        <ErrorState title="Backorder no disponible" description={boResult.error.error} />
      )}
    </section>
  );
}
