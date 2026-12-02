import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { AsigRecord, Pedido } from '@shimano/shared';
import { fetchApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  MetricCard,
  Select,
  StatusBadge,
  Table,
  type TableColumn,
} from '../../src/design-system';
import { assignAsigAction, releaseAsigAction } from './actions';

/**
 * R24 P5.C — /stock-asignado replicando visual legacy sobre App Shell.
 *
 * Lista ASIG por pedido (filtro ?pedidoId=...) + form para asignar y
 * botón por fila para release. Admin-only server-side.
 * El backend aplica FIFO; esta UI solo carga y muestra.
 */

interface PageSearch {
  readonly pedidoId?: string;
  readonly flash?: string;
  readonly flash_code?: string;
}

interface AsigListResponse {
  readonly data: readonly AsigRecord[];
  readonly total: number;
}
interface PedidoListResponse {
  readonly data: readonly Pedido[];
  readonly total: number;
}

export default async function StockAsignadoPage({
  searchParams,
}: {
  readonly searchParams?: Promise<PageSearch>;
}) {
  const sp = (await searchParams) ?? {};
  const token = await getAuthToken();

  let asigList: readonly AsigRecord[] = [];
  let asigErr: { status: number; error: string; code?: string } | null = null;

  if (sp.pedidoId) {
    const r = await fetchApi<AsigListResponse>(
      `/tx/asig/pedido/${encodeURIComponent(sp.pedidoId)}`,
      { token },
    );
    if (r.ok) asigList = r.data.data;
    else asigErr = r.error;
  }

  const pedidosResult = await fetchApi<PedidoListResponse>('/tx/pedidos', { token });

  if (!pedidosResult.ok) {
    return (
      <section style={{ padding: '2rem', maxWidth: 1200, margin: '0 auto' }}>
        <h1 data-testid="asig-heading">Stock Asignado</h1>
        <ErrorState
          title="No pudimos cargar los pedidos"
          description={`${pedidosResult.error.error}${pedidosResult.error.code ? ` [${pedidosResult.error.code}]` : ''}`}
          data-testid="asig-error-pedidos"
        />
      </section>
    );
  }

  async function assignSubmit(formData: FormData): Promise<void> {
    'use server';
    const result = await assignAsigAction(null, formData);
    if (!result.ok) {
      redirect(
        `/stock-asignado?flash=${encodeURIComponent(result.error)}&flash_code=${encodeURIComponent(result.code ?? '')}`,
      );
    }
    redirect(`/stock-asignado?pedidoId=${encodeURIComponent(result.data.pedidoId)}&flash=assigned`);
  }

  async function releaseSubmit(formData: FormData): Promise<void> {
    'use server';
    const asigId = (formData.get('asigId') ?? '').toString();
    const pedidoId = (formData.get('pedidoId') ?? '').toString();
    const r = await releaseAsigAction(asigId);
    if (!r.ok) {
      redirect(
        `/stock-asignado?pedidoId=${encodeURIComponent(pedidoId)}&flash=${encodeURIComponent(r.error)}`,
      );
    }
    redirect(`/stock-asignado?pedidoId=${encodeURIComponent(pedidoId)}&flash=released`);
  }

  // KPIs cuando hay pedido cargado.
  const kpis = sp.pedidoId
    ? {
        total: asigList.length,
        activas: asigList.filter((a) => a.releasedAt === null).length,
        released: asigList.filter((a) => a.releasedAt !== null).length,
        unidades: asigList.reduce((acc, a) => acc + a.qtyAsignada, 0),
      }
    : null;

  const columns: readonly TableColumn<AsigRecord>[] = [
    {
      key: 'id',
      header: 'ID',
      cell: (a) => <code style={{ fontSize: 11 }}>{a.id}</code>,
    },
    {
      key: 'sku',
      header: 'SKU',
      sortKey: (a) => a.sku,
      cell: (a) => <code style={{ fontSize: 12 }}>{a.sku}</code>,
    },
    {
      key: 'dep',
      header: 'Dep.',
      cell: (a) => <span>{a.deposito}</span>,
    },
    {
      key: 'asign',
      header: 'Asign.',
      align: 'right',
      sortKey: (a) => a.qtyAsignada,
      cell: (a) => <strong>{a.qtyAsignada}</strong>,
    },
    {
      key: 'entreg',
      header: 'Entreg.',
      align: 'right',
      sortKey: (a) => a.qtyEntregada,
      cell: (a) => <span>{a.qtyEntregada}</span>,
    },
    {
      key: 'estado',
      header: 'Estado',
      cell: (a) =>
        a.releasedAt ? (
          <StatusBadge status="cancelled" label="liberada" />
        ) : (
          <StatusBadge status="ASIG" />
        ),
    },
    {
      key: 'assignedAt',
      header: 'Asignado',
      sortKey: (a) => a.assignedAt,
      cell: (a) => (
        <span style={{ fontSize: 12, color: '#86868b' }}>
          {new Date(a.assignedAt).toLocaleString('es-AR')}
        </span>
      ),
    },
    {
      key: 'accion',
      header: '',
      align: 'right',
      cell: (a) =>
        a.releasedAt ? (
          <span style={{ fontSize: 12, color: '#86868b' }}>—</span>
        ) : (
          <form action={releaseSubmit} style={{ display: 'inline' }}>
            <input type="hidden" name="asigId" value={a.id} />
            <input type="hidden" name="pedidoId" value={sp.pedidoId ?? ''} />
            <Button
              type="submit"
              variant="destructive"
              size="sm"
              data-testid={`asig-release-${a.id}`}
            >
              Liberar
            </Button>
          </form>
        ),
    },
  ];

  return (
    <section style={{ padding: '2rem', maxWidth: 1200, margin: '0 auto' }}>
      <header style={{ marginBottom: 20 }}>
        <h1 data-testid="asig-heading" style={{ margin: 0, fontSize: 26, letterSpacing: '-0.022em' }}>
          Stock Asignado (ASIG)
        </h1>
        <p style={{ margin: '4px 0 0', color: '#86868b', fontSize: 14 }}>
          Admin-only. El backend aplica FIFO sobre el stock libre del depósito.
        </p>
      </header>

      {sp.flash === 'assigned' ? (
        <Card
          data-testid="asig-flash-assigned"
          style={{ background: '#e4f8e9', borderColor: '#1f7a33', color: '#1f7a33', marginBottom: 16 }}
          padded={false}
        >
          <div style={{ padding: 12 }}>✓ ASIG creada.</div>
        </Card>
      ) : null}
      {sp.flash === 'released' ? (
        <Card
          data-testid="asig-flash-released"
          style={{ background: '#e8f3fc', borderColor: '#2378b2', color: '#2378b2', marginBottom: 16 }}
          padded={false}
        >
          <div style={{ padding: 12 }}>ℹ ASIG liberada.</div>
        </Card>
      ) : null}
      {sp.flash && sp.flash !== 'assigned' && sp.flash !== 'released' ? (
        <Card
          data-testid="asig-flash-err"
          style={{ background: '#fde5e4', borderColor: '#9b1a13', color: '#9b1a13', marginBottom: 16 }}
          padded={false}
        >
          <div style={{ padding: 12 }}>
            ⊗ Error: {sp.flash}
            {sp.flash_code ? ` (${sp.flash_code})` : ''}
          </div>
        </Card>
      ) : null}

      {/* Form asignar */}
      <details open style={{ marginBottom: 20 }}>
        <summary
          style={{
            cursor: 'pointer',
            fontWeight: 600,
            padding: '8px 0',
            fontSize: 14,
            color: '#49A2DA',
          }}
        >
          + Asignar manualmente
        </summary>
        <div style={{ marginTop: 12 }}>
          <Card data-testid="asig-form-card">
            <form action={assignSubmit} style={{ display: 'grid', gap: 16 }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                  gap: 12,
                }}
              >
                <Select name="pedidoId" label="Pedido" required data-testid="asig-sel-pedido">
                  <option value="">-- elegir --</option>
                  {pedidosResult.data.data.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.id} ({p.clienteId})
                    </option>
                  ))}
                </Select>
                <Input
                  name="pedidoLineaId"
                  label="Línea ID"
                  required
                  minLength={1}
                  maxLength={64}
                  placeholder="linea-123"
                  data-testid="asig-input-linea"
                />
                <Input
                  name="sku"
                  label="SKU"
                  required
                  pattern="^[A-Z0-9\-]{3,32}$"
                  placeholder="SKU-001"
                  style={{ textTransform: 'uppercase' }}
                  data-testid="asig-input-sku"
                />
                <Input
                  name="deposito"
                  label="Depósito"
                  defaultValue="11"
                  maxLength={32}
                  data-testid="asig-input-dep"
                />
                <Input
                  name="qty"
                  label="Cantidad"
                  type="number"
                  min={1}
                  step={1}
                  required
                  data-testid="asig-input-qty"
                />
              </div>
              <div>
                <Button type="submit" variant="primary" size="md" data-testid="asig-btn-asignar">
                  Asignar
                </Button>
              </div>
            </form>
          </Card>
        </div>
      </details>

      {/* Buscador por pedido */}
      <form method="GET" action="/stock-asignado" style={{ marginBottom: 20 }}>
        <Card title="Ver ASIG del pedido" data-testid="asig-buscar-card">
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
            <div style={{ flex: 1 }}>
              <Input
                name="pedidoId"
                label="Pedido ID"
                defaultValue={sp.pedidoId ?? ''}
                placeholder="pedido-123"
                data-testid="asig-input-buscar"
              />
            </div>
            <Button type="submit" variant="primary" size="md" data-testid="asig-btn-buscar">
              Ver ASIG
            </Button>
          </div>
        </Card>
      </form>

      {sp.pedidoId ? (
        <>
          {kpis ? (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: 16,
                marginBottom: 20,
              }}
            >
              <MetricCard
                label="Asignaciones"
                value={kpis.total}
                data-testid="asig-metric-total"
              />
              <MetricCard
                label="Activas"
                value={kpis.activas}
                deltaVariant="positive"
                data-testid="asig-metric-activas"
              />
              <MetricCard
                label="Liberadas"
                value={kpis.released}
                data-testid="asig-metric-released"
              />
              <MetricCard
                label="Unidades"
                value={kpis.unidades}
                data-testid="asig-metric-units"
              />
            </div>
          ) : null}

          <h2 style={{ fontSize: 18, letterSpacing: '-0.022em', margin: '20px 0 12px' }}>
            ASIG de <code style={{ fontSize: 16 }}>{sp.pedidoId}</code>
          </h2>

          {asigErr ? (
            <ErrorState
              title="No pudimos cargar ASIG"
              description={`${asigErr.error}${asigErr.status > 0 ? ` · HTTP ${asigErr.status}` : ''}`}
              data-testid="asig-error-list"
            />
          ) : asigList.length === 0 ? (
            <EmptyState
              title="Sin ASIG"
              description="Este pedido no tiene stock asignado todavía."
              data-testid="asig-empty"
            />
          ) : (
            <Card padded={false} data-testid="asig-card">
              <Table<AsigRecord>
                rows={asigList}
                columns={columns}
                getRowKey={(a) => a.id}
                sortable
                caption={`ASIG del pedido ${sp.pedidoId}`}
                data-testid="asig-table"
              />
            </Card>
          )}

          <p style={{ marginTop: 16 }}>
            <Link
              href={`/pedidos/${encodeURIComponent(sp.pedidoId)}`}
              style={{ fontSize: 14, color: '#49A2DA' }}
              data-testid="asig-ver-pedido"
            >
              Ver pedido →
            </Link>
          </p>
        </>
      ) : (
        <EmptyState
          title="Elegí un pedido"
          description="Ingresá un ID de pedido en el buscador para ver sus ASIG."
          data-testid="asig-prompt"
        />
      )}
    </section>
  );
}
