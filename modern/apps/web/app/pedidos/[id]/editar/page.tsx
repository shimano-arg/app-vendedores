import Link from 'next/link';
import { redirect } from 'next/navigation';
import { fetchApi } from '../../../../lib/api-client';
import { getAuthToken } from '../../../../lib/auth-token';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  Table,
  type TableColumn,
} from '../../../../src/design-system';
import { addLineAction, updateLineAction, deleteLineAction } from '../../actions';

/**
 * R24 P5.C — /pedidos/[id]/editar replicando visual legacy con design system.
 *
 * Solo state=draft|pending son editables; otros redirigen al detalle.
 * Line edit vía Server Actions (progressive enhancement).
 */

interface PedidoDetailLine {
  readonly id: string;
  readonly sku: string;
  readonly cantidad: number;
  readonly precioUnitario: number;
  readonly estado?: string;
}
interface PedidoDetail {
  readonly id: string;
  readonly vendedorId: string;
  readonly clienteId: string;
  readonly state: string;
  readonly lineas: readonly PedidoDetailLine[];
}

interface PageParams {
  readonly id: string;
}
interface PageSearch {
  readonly flash?: string;
  readonly flash_code?: string;
}

const EDITABLE_STATES = new Set(['draft', 'pending']);

async function getPedido(id: string, token: string | undefined): Promise<PedidoDetail | null> {
  const result = await fetchApi<PedidoDetail>(`/tx/pedidos/${encodeURIComponent(id)}`, { token });
  return result.ok ? result.data : null;
}

export default async function PedidoEditarPage({
  params,
  searchParams,
}: {
  readonly params: Promise<PageParams>;
  readonly searchParams?: Promise<PageSearch>;
}) {
  const { id } = await params;
  const sp = (await searchParams) ?? {};
  const token = await getAuthToken();

  if (!token) {
    return (
      <section style={{ padding: '2rem', maxWidth: 1100, margin: '0 auto' }}>
        <h1 data-testid="editar-pedido-heading">Editar pedido</h1>
        <ErrorState
          title="Auth requerida"
          description="Necesitás estar logueado para editar un pedido."
          data-testid="editar-error-auth"
        />
      </section>
    );
  }

  const pedido = await getPedido(id, token);
  if (!pedido) {
    return (
      <section style={{ padding: '2rem', maxWidth: 1100, margin: '0 auto' }}>
        <h1 data-testid="editar-pedido-heading">Editar pedido</h1>
        <ErrorState title="Pedido no encontrado" data-testid="editar-error-404" />
      </section>
    );
  }

  if (!EDITABLE_STATES.has(pedido.state)) {
    redirect(
      `/pedidos/${encodeURIComponent(id)}?flash=not_editable&flash_code=state_${pedido.state}`,
    );
  }

  const lineas = pedido.lineas ?? [];

  const columns: readonly TableColumn<PedidoDetailLine>[] = [
    {
      key: 'sku',
      header: 'SKU',
      cell: (l) => <code style={{ fontSize: 12 }}>{l.sku}</code>,
    },
    {
      key: 'cantidad',
      header: 'Cantidad',
      cell: (l) => (
        <form action={updateLineAction} style={{ display: 'flex', gap: 6 }}>
          <input type="hidden" name="pedidoId" value={id} />
          <input type="hidden" name="lineId" value={l.id} />
          <input
            type="number"
            name="cantidad"
            defaultValue={l.cantidad}
            min={1}
            max={100000}
            style={{
              width: 80,
              padding: '4px 8px',
              border: '1px solid #d2d2d7',
              borderRadius: 8,
              fontFamily: 'inherit',
            }}
            data-testid={`edit-cant-${l.id}`}
          />
          <Button type="submit" variant="secondary" size="sm" data-testid={`btn-cant-${l.id}`}>
            qty
          </Button>
        </form>
      ),
    },
    {
      key: 'precio',
      header: 'Precio unit.',
      cell: (l) => (
        <form action={updateLineAction} style={{ display: 'flex', gap: 6 }}>
          <input type="hidden" name="pedidoId" value={id} />
          <input type="hidden" name="lineId" value={l.id} />
          <input
            type="number"
            name="precioUnitario"
            defaultValue={l.precioUnitario}
            min={0}
            step="0.01"
            style={{
              width: 120,
              padding: '4px 8px',
              border: '1px solid #d2d2d7',
              borderRadius: 8,
              fontFamily: 'inherit',
            }}
            data-testid={`edit-precio-${l.id}`}
          />
          <Button type="submit" variant="secondary" size="sm" data-testid={`btn-precio-${l.id}`}>
            $
          </Button>
        </form>
      ),
    },
    {
      key: 'acciones',
      header: '',
      align: 'right',
      cell: (l) => (
        <form action={deleteLineAction}>
          <input type="hidden" name="pedidoId" value={id} />
          <input type="hidden" name="lineId" value={l.id} />
          <Button type="submit" variant="destructive" size="sm" data-testid={`btn-del-${l.id}`}>
            Quitar
          </Button>
        </form>
      ),
    },
  ];

  return (
    <section style={{ padding: '2rem', maxWidth: 1100, margin: '0 auto' }}>
      <nav style={{ fontSize: 13, marginBottom: 12 }}>
        <Link href="/pedidos" style={{ color: '#49A2DA' }}>
          Pedidos
        </Link>
        <span style={{ color: '#86868b' }}> · </span>
        <Link href={`/pedidos/${encodeURIComponent(id)}`} style={{ color: '#49A2DA' }}>
          {id.slice(0, 12)}
        </Link>
        <span style={{ color: '#86868b' }}> · </span>
        <span>Editar</span>
      </nav>

      <header style={{ marginBottom: 20 }}>
        <h1 data-testid="editar-pedido-heading" style={{ margin: 0, fontSize: 26, letterSpacing: '-0.022em' }}>
          Editar pedido
        </h1>
        <p style={{ margin: '4px 0 0', color: '#86868b', fontSize: 14 }}>
          Estado actual: <strong>{pedido.state}</strong> · Líneas: {lineas.length}
        </p>
      </header>

      {sp.flash === 'ok' ? (
        <Card
          data-testid="editar-flash-ok"
          style={{ background: '#e4f8e9', borderColor: '#1f7a33', color: '#1f7a33', marginBottom: 16 }}
          padded={false}
        >
          <div style={{ padding: 12 }}>✓ Operación aplicada.</div>
        </Card>
      ) : null}
      {sp.flash === 'err' ? (
        <Card
          data-testid="editar-flash-err"
          style={{ background: '#fde5e4', borderColor: '#9b1a13', color: '#9b1a13', marginBottom: 16 }}
          padded={false}
        >
          <div style={{ padding: 12 }}>
            ⊗ Error: {sp.flash_code ?? 'unknown'}
          </div>
        </Card>
      ) : null}

      <Card
        title="Líneas"
        subtitle="Click en el botón para aplicar el cambio por fila."
        data-testid="editar-lineas-card"
        padded={false}
      >
        {lineas.length === 0 ? (
          <div style={{ padding: 24 }}>
            <EmptyState title="Sin líneas" description="Agregá una línea abajo." />
          </div>
        ) : (
          <Table<PedidoDetailLine>
            rows={lineas}
            columns={columns}
            getRowKey={(l) => l.id}
            caption="Líneas editables del pedido"
            data-testid="editar-lineas-table"
          />
        )}
      </Card>

      <div style={{ marginTop: 24 }}>
        <Card title="Agregar línea" data-testid="add-line-card">
          <form action={addLineAction} style={{ display: 'grid', gap: 16 }}>
            <input type="hidden" name="pedidoId" value={id} />
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                gap: 12,
              }}
            >
              <Input
                name="sku"
                label="SKU"
                required
                minLength={3}
                maxLength={32}
                placeholder="SKU-001"
                data-testid="add-sku"
              />
              <Input
                type="number"
                name="cantidad"
                label="Cantidad"
                required
                min={1}
                max={100000}
                data-testid="add-cant"
              />
              <Input
                type="number"
                name="precioUnitario"
                label="Precio unit."
                required
                min={0}
                step="0.01"
                data-testid="add-precio"
              />
            </div>
            <div>
              <Button type="submit" variant="primary" size="md" data-testid="btn-add-line">
                + Agregar línea
              </Button>
            </div>
          </form>
        </Card>
      </div>
    </section>
  );
}
