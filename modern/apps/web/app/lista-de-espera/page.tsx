import Link from 'next/link';
import { redirect } from 'next/navigation';
import { fetchApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  MetricCard,
  StatusBadge,
  Table,
  TextArea,
  type TableColumn,
} from '../../src/design-system';
import { createWaitlistAction, materializeWaitlistAction } from './actions';
import type { WaitlistItemInput } from '@shimano/shared';

/**
 * R24 P5.C — /lista-de-espera replicando visual legacy sobre App Shell.
 *
 * REGLA INVIOLABLE I3 / v974 2026-09-17:
 *   La lista de espera NO reserva stock. Es una pre-carga.
 *   Solo state='ASIG' + confirmed reservan stock.
 *   Al "Promover a pedido", se crea un pedido pending que recién
 *   compromete stock al confirmarlo.
 *
 * Este comentario queda como guard contra cambios futuros.
 */

interface Waitlist {
  readonly id: string;
  readonly vendedorId: string;
  readonly clienteId: string;
  readonly items: readonly WaitlistItemInput[];
  readonly notas?: string | null;
  readonly createdAt: string;
  readonly materializedAt: string | null;
  readonly materializedPedidoId: string | null;
}
interface WaitlistListResponse {
  readonly data: readonly Waitlist[];
  readonly total: number;
}

interface PageSearch {
  readonly flash?: string;
  readonly flash_code?: string;
  readonly flash_pedido?: string;
}

export default async function WaitlistPage({
  searchParams,
}: {
  readonly searchParams?: Promise<PageSearch>;
}) {
  const sp = (await searchParams) ?? {};
  const token = await getAuthToken();

  const result = await fetchApi<WaitlistListResponse>('/tx/waitlists', { token });
  if (!result.ok) {
    return (
      <section style={{ padding: '2rem', maxWidth: 1200, margin: '0 auto' }}>
        <h1 data-testid="waitlist-heading">Lista de espera</h1>
        <ErrorState
          title="No pudimos cargar la lista"
          description={`${result.error.error}${result.error.code ? ` [${result.error.code}]` : ''}`}
          data-testid="wl-error"
        />
      </section>
    );
  }

  async function createSubmit(formData: FormData): Promise<void> {
    'use server';
    const r = await createWaitlistAction(null, formData);
    if (!r.ok) {
      redirect(
        `/lista-de-espera?flash=${encodeURIComponent(r.error)}&flash_code=${encodeURIComponent(r.code ?? '')}`,
      );
    }
    redirect('/lista-de-espera?flash=created');
  }

  async function materializeSubmit(formData: FormData): Promise<void> {
    'use server';
    const waitlistId = (formData.get('waitlistId') ?? '').toString();
    const r = await materializeWaitlistAction(waitlistId);
    if (!r.ok) {
      redirect(
        `/lista-de-espera?flash=${encodeURIComponent(r.error)}&flash_code=${encodeURIComponent(r.code ?? '')}`,
      );
    }
    redirect(`/lista-de-espera?flash=materialized&flash_pedido=${encodeURIComponent(r.data.pedido.id)}`);
  }

  const waitlists = result.data.data;
  const activas = waitlists.filter((w) => w.materializedPedidoId === null).length;
  const materializadas = waitlists.filter((w) => w.materializedPedidoId !== null).length;
  const totalItems = waitlists.reduce((acc, w) => acc + w.items.length, 0);

  const columns: readonly TableColumn<Waitlist>[] = [
    {
      key: 'id',
      header: 'ID',
      cell: (w) => <code style={{ fontSize: 11 }}>{w.id}</code>,
    },
    {
      key: 'cliente',
      header: 'Cliente',
      sortKey: (w) => w.clienteId,
      cell: (w) => <span>{w.clienteId}</span>,
    },
    {
      key: 'vendedor',
      header: 'Vendedor',
      sortKey: (w) => w.vendedorId,
      cell: (w) => <span style={{ fontSize: 13, color: '#86868b' }}>{w.vendedorId}</span>,
    },
    {
      key: 'items',
      header: 'Items',
      align: 'right',
      sortKey: (w) => w.items.length,
      cell: (w) => <strong>{w.items.length}</strong>,
    },
    {
      key: 'creado',
      header: 'Creada',
      sortKey: (w) => w.createdAt,
      cell: (w) => (
        <span style={{ fontSize: 12, color: '#86868b' }}>
          {new Date(w.createdAt).toLocaleString('es-AR')}
        </span>
      ),
    },
    {
      key: 'estado',
      header: 'Estado',
      cell: (w) =>
        w.materializedPedidoId ? (
          <Link
            href={`/pedidos/${encodeURIComponent(w.materializedPedidoId)}`}
            style={{ textDecoration: 'none' }}
            data-testid={`wl-pedido-link-${w.id}`}
          >
            <StatusBadge status="invoiced" label={`pedido ${w.materializedPedidoId.slice(0, 8)}`} />
          </Link>
        ) : (
          <StatusBadge status="pending" label="pre-carga" />
        ),
    },
    {
      key: 'accion',
      header: '',
      align: 'right',
      cell: (w) =>
        w.materializedPedidoId === null ? (
          <form action={materializeSubmit} style={{ display: 'inline' }}>
            <input type="hidden" name="waitlistId" value={w.id} />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              data-testid={`wl-promover-${w.id}`}
            >
              Promover a pedido
            </Button>
          </form>
        ) : (
          <span style={{ fontSize: 12, color: '#86868b' }}>—</span>
        ),
    },
  ];

  return (
    <section style={{ padding: '2rem', maxWidth: 1200, margin: '0 auto' }}>
      <header style={{ marginBottom: 20 }}>
        <h1 data-testid="waitlist-heading" style={{ margin: 0, fontSize: 26, letterSpacing: '-0.022em' }}>
          Lista de espera
        </h1>
        <p style={{ margin: '4px 0 0', color: '#86868b', fontSize: 14 }}>
          Pre-cargas que NO reservan stock. Al promover se crea un pedido pending.
        </p>
      </header>

      {/* Info card de regla I3 / v974 — NO quitar: es guard comercial. */}
      <Card
        data-testid="wl-regla-i3"
        style={{
          background: '#e8f3fc',
          borderColor: '#2378b2',
          color: '#2378b2',
          marginBottom: 16,
        }}
        padded={false}
      >
        <div style={{ padding: 12, fontSize: 13 }}>
          ℹ <strong>Regla I3 / v974:</strong> la lista de espera <em>no</em> reserva
          stock. Es una pre-carga. Al &ldquo;Promover a pedido&rdquo; se crea un pedido
          pending que recién compromete stock al confirmarlo.
        </div>
      </Card>

      {/* Flash messages */}
      {sp.flash === 'created' ? (
        <Card
          data-testid="wl-flash-created"
          style={{ background: '#e4f8e9', borderColor: '#1f7a33', color: '#1f7a33', marginBottom: 16 }}
          padded={false}
        >
          <div style={{ padding: 12 }}>✓ Waitlist creada.</div>
        </Card>
      ) : null}
      {sp.flash === 'materialized' ? (
        <Card
          data-testid="wl-flash-materialized"
          style={{ background: '#e4f8e9', borderColor: '#1f7a33', color: '#1f7a33', marginBottom: 16 }}
          padded={false}
        >
          <div style={{ padding: 12 }}>
            ✓ Pedido creado desde waitlist:{' '}
            {sp.flash_pedido ? (
              <Link href={`/pedidos/${encodeURIComponent(sp.flash_pedido)}`}>
                <code>{sp.flash_pedido}</code>
              </Link>
            ) : null}
            .
          </div>
        </Card>
      ) : null}
      {sp.flash && sp.flash !== 'created' && sp.flash !== 'materialized' ? (
        <Card
          data-testid="wl-flash-err"
          style={{ background: '#fde5e4', borderColor: '#9b1a13', color: '#9b1a13', marginBottom: 16 }}
          padded={false}
        >
          <div style={{ padding: 12 }}>
            ⊗ Error: {sp.flash}
            {sp.flash_code ? ` (${sp.flash_code})` : ''}
          </div>
        </Card>
      ) : null}

      {/* KPIs */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: 16,
          marginBottom: 20,
        }}
      >
        <MetricCard label="Total" value={result.data.total} data-testid="wl-metric-total" />
        <MetricCard label="Activas (pre-carga)" value={activas} data-testid="wl-metric-activas" />
        <MetricCard
          label="Materializadas"
          value={materializadas}
          deltaVariant="positive"
          data-testid="wl-metric-materializadas"
        />
        <MetricCard label="Items (suma)" value={totalItems} data-testid="wl-metric-items" />
      </div>

      {/* Formulario alta */}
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
          + Nueva pre-carga
        </summary>
        <div style={{ marginTop: 12 }}>
          <Card data-testid="wl-form-card">
            <form action={createSubmit} style={{ display: 'grid', gap: 16 }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                  gap: 12,
                }}
              >
                <Input
                  name="vendedorId"
                  label="Vendedor ID"
                  required
                  maxLength={64}
                  data-testid="wl-input-vendedor"
                />
                <Input
                  name="clienteId"
                  label="Cliente ID"
                  required
                  maxLength={64}
                  data-testid="wl-input-cliente"
                />
              </div>
              <TextArea
                name="items_json"
                label="Items (JSON array)"
                required
                rows={4}
                defaultValue='[{"sku":"SKU-001","cantidad":1,"precioUnitario":100}]'
                data-testid="wl-input-items"
                style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12 }}
              />
              <TextArea
                name="notas"
                label="Notas (opcional)"
                rows={2}
                maxLength={1024}
                data-testid="wl-input-notas"
              />
              <div>
                <Button type="submit" variant="primary" size="md" data-testid="wl-btn-crear">
                  Crear waitlist
                </Button>
              </div>
            </form>
          </Card>
        </div>
      </details>

      {/* Lista */}
      <h2 style={{ fontSize: 18, letterSpacing: '-0.022em', margin: '28px 0 12px' }}>
        Waitlists activas
      </h2>
      {waitlists.length === 0 ? (
        <EmptyState
          title="Sin waitlists"
          description="Creá una pre-carga para empezar."
          data-testid="wl-empty"
        />
      ) : (
        <Card padded={false} data-testid="wl-card">
          <Table<Waitlist>
            rows={waitlists}
            columns={columns}
            getRowKey={(w) => w.id}
            sortable
            caption="Lista de waitlists"
            data-testid="wl-table"
          />
        </Card>
      )}
    </section>
  );
}
