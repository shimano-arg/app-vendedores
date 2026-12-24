import Link from 'next/link';
import type { Pedido, PedidoStateT } from '@shimano/shared';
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
  SearchInput,
  Select,
  StatusBadge,
  Table,
  type TableColumn,
} from '../../src/design-system';

/**
 * R24 P5.C — Pantalla /pedidos replicando visual legacy (apple-design v653)
 * sobre el App Shell moderno. Usa exclusivamente componentes del design
 * system P5.B: `<Table>`, `<Card>`, `<StatusBadge>`, `<FilterPanel>`,
 * `<Button>`, `<MetricCard>`, `<EmptyState>`, `<ErrorState>`.
 *
 * Consume GET /tx/pedidos (Hono, Kysely+PG desde R24 P7). Filtros via
 * query string (?state=&cliente=&q=). Server Component.
 */

interface PedidoListResponse {
  readonly data: readonly Pedido[];
  readonly total: number;
}

interface PedidosPageSearch {
  readonly state?: string;
  readonly q?: string;
  readonly cliente?: string;
  readonly flash?: string;
  readonly flash_pedido?: string;
}

const STATE_OPTIONS: readonly PedidoStateT[] = [
  'draft',
  'pending',
  'confirmed',
  'backorder',
  'invoiced',
  'cancelled',
];

function filterPedidos(list: readonly Pedido[], search: PedidosPageSearch): readonly Pedido[] {
  let out = list;
  if (search.state && STATE_OPTIONS.includes(search.state as PedidoStateT)) {
    out = out.filter((p) => p.state === search.state);
  }
  if (search.cliente) {
    const needle = search.cliente.toLowerCase();
    out = out.filter((p) => p.clienteId.toLowerCase().includes(needle));
  }
  if (search.q) {
    const needle = search.q.toLowerCase();
    out = out.filter(
      (p) =>
        p.id.toLowerCase().includes(needle) ||
        p.clienteId.toLowerCase().includes(needle) ||
        p.vendedorId.toLowerCase().includes(needle),
    );
  }
  return out;
}

export default async function PedidosPage({
  searchParams,
}: {
  readonly searchParams?: Promise<PedidosPageSearch>;
}) {
  const sp = (await searchParams) ?? {};
  const token = await getAuthToken();
  const result = await fetchApi<PedidoListResponse>('/tx/pedidos', { token });

  if (!result.ok) {
    return (
      <section style={{ padding: '2rem', maxWidth: 1200, margin: '0 auto' }}>
        <h1 data-testid="pedidos-heading">Pedidos</h1>
        <ErrorState
          title="No pudimos cargar los pedidos"
          description={`${result.error.error}${result.error.code ? ` [${result.error.code}]` : ''}${result.error.status > 0 ? ` · HTTP ${result.error.status}` : ''}`}
          data-testid="pedidos-error"
        />
      </section>
    );
  }

  const filtered = filterPedidos(result.data.data, sp);

  const totales = {
    total: result.data.total,
    pendientes: result.data.data.filter((p) => p.state === 'pending').length,
    confirmados: result.data.data.filter((p) => p.state === 'confirmed').length,
    backorder: result.data.data.filter((p) => p.state === 'backorder').length,
  };

  const columns: readonly TableColumn<Pedido>[] = [
    {
      key: 'id',
      header: 'ID',
      sortKey: (p) => p.id,
      cell: (p) => (
        <Link
          href={`/pedidos/${encodeURIComponent(p.id)}`}
          style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12 }}
          data-testid={`pedido-link-${p.id}`}
        >
          {p.id}
        </Link>
      ),
    },
    {
      key: 'cliente',
      header: 'Cliente',
      sortKey: (p) => p.clienteId,
      cell: (p) => <span>{p.clienteId}</span>,
    },
    {
      key: 'vendedor',
      header: 'Vendedor',
      sortKey: (p) => p.vendedorId,
      cell: (p) => <span style={{ color: '#86868b', fontSize: 13 }}>{p.vendedorId}</span>,
    },
    {
      key: 'state',
      header: 'Estado',
      sortKey: (p) => p.state,
      cell: (p) => <StatusBadge status={p.state} data-testid={`estado-${p.id}`} />,
    },
    {
      key: 'items',
      header: 'Items',
      align: 'right',
      sortKey: (p) => p.lineas.length,
      cell: (p) => <strong>{p.lineas.length}</strong>,
    },
    {
      key: 'total',
      header: 'Total',
      align: 'right',
      sortKey: (p) => p.lineas.reduce((acc, l) => acc + l.precioUnitario * l.cantidad, 0),
      cell: (p) => {
        const total = p.lineas.reduce((acc, l) => acc + l.precioUnitario * l.cantidad, 0);
        return (
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>
            $ {total.toLocaleString('es-AR')}
          </span>
        );
      },
    },
    {
      key: 'createdAt',
      header: 'Creado',
      sortKey: (p) => p.createdAt,
      cell: (p) => (
        <span style={{ fontSize: 12, color: '#86868b' }}>
          {new Date(p.createdAt).toLocaleString('es-AR')}
        </span>
      ),
    },
    {
      key: 'acciones',
      header: '',
      align: 'right',
      cell: (p) => (
        <Link
          href={`/pedidos/${encodeURIComponent(p.id)}`}
          style={{ fontSize: 13 }}
          data-testid={`accion-ver-${p.id}`}
        >
          Ver →
        </Link>
      ),
    },
  ];

  return (
    <section style={{ padding: '2rem', maxWidth: 1200, margin: '0 auto' }}>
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
            data-testid="pedidos-heading"
            style={{ margin: 0, fontSize: 26, letterSpacing: '-0.022em' }}
          >
            Pedidos
          </h1>
          <p style={{ margin: '4px 0 0', color: '#86868b', fontSize: 14 }}>
            Gestión de pedidos del canal comercial.
          </p>
        </div>
        <Link href="/pedidos/nuevo" style={{ textDecoration: 'none' }}>
          <Button variant="primary" size="md" data-testid="nuevo-pedido-btn">
            + Nuevo pedido
          </Button>
        </Link>
      </header>

      {/* KPIs resumen (apple cards). */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: 16,
          marginBottom: 20,
        }}
      >
        <MetricCard label="Total" value={totales.total} data-testid="metric-total" />
        <MetricCard
          label="Pendientes"
          value={totales.pendientes}
          deltaVariant="neutral"
          data-testid="metric-pendientes"
        />
        <MetricCard
          label="Confirmados"
          value={totales.confirmados}
          deltaVariant="positive"
          data-testid="metric-confirmados"
        />
        <MetricCard
          label="Backorder"
          value={totales.backorder}
          deltaVariant="negative"
          data-testid="metric-backorder"
        />
      </div>

      {/* Flash messages */}
      {sp.flash === 'created' ? (
        <Card
          data-testid="flash-success"
          style={{
            background: '#e4f8e9',
            borderColor: '#1f7a33',
            color: '#1f7a33',
            marginBottom: 16,
            padding: 12,
          }}
          padded={false}
        >
          <div style={{ padding: 12 }}>
            ✓ Pedido creado{sp.flash_pedido ? ` (${sp.flash_pedido})` : ''}.
          </div>
        </Card>
      ) : null}
      {sp.flash === 'confirmed' ? (
        <Card
          data-testid="flash-confirmed"
          style={{ background: '#e8f3fc', borderColor: '#2378b2', color: '#2378b2', marginBottom: 16 }}
          padded={false}
        >
          <div style={{ padding: 12 }}>✓ Pedido confirmado.</div>
        </Card>
      ) : null}
      {sp.flash === 'cancelled' ? (
        <Card
          data-testid="flash-cancelled"
          style={{ background: '#fde5e4', borderColor: '#9b1a13', color: '#9b1a13', marginBottom: 16 }}
          padded={false}
        >
          <div style={{ padding: 12 }}>⊗ Pedido cancelado.</div>
        </Card>
      ) : null}

      {/* Filtros (form GET para SSR / no-JS). */}
      <form method="GET" action="/pedidos" style={{ marginBottom: 20 }}>
        <FilterPanel
          data-testid="pedidos-filtros"
          actions={
            <div style={{ display: 'flex', gap: 8 }}>
              <Button type="submit" variant="primary" size="sm" data-testid="btn-filtrar">
                Filtrar
              </Button>
              <Link
                href="/pedidos"
                style={{ fontSize: 13, color: '#49A2DA', alignSelf: 'center' }}
                data-testid="btn-limpiar"
              >
                Limpiar
              </Link>
            </div>
          }
        >
          <Select
            name="state"
            label="Estado"
            defaultValue={sp.state ?? ''}
            data-testid="filtro-state"
          >
            <option value="">Todos</option>
            {STATE_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
          <Input
            name="cliente"
            label="Cliente"
            defaultValue={sp.cliente ?? ''}
            placeholder="cliente-123"
            data-testid="filtro-cliente"
          />
          <SearchInput
            name="q"
            label="Buscar"
            defaultValue={sp.q ?? ''}
            placeholder="id / vendedor / cliente"
            data-testid="filtro-q"
          />
        </FilterPanel>
      </form>

      <p style={{ color: '#86868b', fontSize: 13, margin: '0 0 8px' }}>
        Mostrando <strong>{filtered.length}</strong> de {result.data.total} pedidos.
      </p>

      {filtered.length === 0 ? (
        <EmptyState
          title="Sin resultados"
          description="Ajustá los filtros o creá un nuevo pedido para verlo acá."
          action={
            <Link href="/pedidos/nuevo" style={{ textDecoration: 'none' }}>
              <Button variant="primary" size="sm">
                + Nuevo pedido
              </Button>
            </Link>
          }
          data-testid="pedidos-empty"
        />
      ) : (
        <Card data-testid="pedidos-card" padded={false}>
          <Table<Pedido>
            rows={filtered}
            columns={columns}
            getRowKey={(p) => p.id}
            sortable
            pageSize={filtered.length > 25 ? 25 : undefined}
            caption="Lista de pedidos filtrada"
            data-testid="pedidos-table"
          />
        </Card>
      )}
    </section>
  );
}
