import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { RepartoState } from '@shimano/shared';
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
  type TableColumn,
} from '../../src/design-system';
import {
  createRepartoAction,
  addItemRepartoAction,
  markDeliveredAction,
} from './actions';

/**
 * R24 P5.C — /reparto replicando visual legacy sobre App Shell.
 *
 * Reparto (admin-only) consume stock ASIG y marca delivered (I4).
 * NO vende; el tránsito dep 11 → dep 12 (Pablo, 6-7d antes dep 11) lo
 * registra el backend via stock.movements al markDelivered.
 *
 * El endpoint GET /tx/repartos/:id devuelve {reparto, items}, pero no
 * hay GET /tx/repartos (lista). Mientras se agrega, el buscador por id
 * es la vía principal.
 */

interface PageSearch {
  readonly id?: string;
  readonly flash?: string;
  readonly flash_code?: string;
}

interface RepartoDetail {
  readonly reparto: {
    readonly id: string;
    readonly ruta: string;
    readonly choferId: string | null;
    readonly fechaSalida: string;
    readonly state: RepartoState;
    readonly createdAt: string;
  };
  readonly items: readonly RepartoItem[];
}

interface RepartoItem {
  readonly id: string;
  readonly repartoId: string;
  readonly stockAsignadoId: string;
  readonly qtyAEntregar: number;
  readonly qtyEntregada: number;
  readonly entregadoAt: string | null;
}

export default async function RepartoPage({
  searchParams,
}: {
  readonly searchParams?: Promise<PageSearch>;
}) {
  const sp = (await searchParams) ?? {};
  const token = await getAuthToken();

  let detail: RepartoDetail | null = null;
  let detailErr: { status: number; error: string; code?: string } | null = null;
  if (sp.id) {
    const r = await fetchApi<RepartoDetail>(`/tx/repartos/${encodeURIComponent(sp.id)}`, { token });
    if (r.ok) detail = r.data;
    else detailErr = r.error;
  }

  async function createSubmit(formData: FormData): Promise<void> {
    'use server';
    const r = await createRepartoAction(null, formData);
    if (!r.ok) {
      redirect(
        `/reparto?flash=${encodeURIComponent(r.error)}&flash_code=${encodeURIComponent(r.code ?? '')}`,
      );
    }
    redirect(`/reparto?id=${encodeURIComponent(r.data.id)}&flash=created`);
  }

  async function addItemSubmit(formData: FormData): Promise<void> {
    'use server';
    const repartoId = (formData.get('repartoId') ?? '').toString();
    const r = await addItemRepartoAction(null, formData);
    if (!r.ok) {
      redirect(
        `/reparto?id=${encodeURIComponent(repartoId)}&flash=${encodeURIComponent(r.error)}`,
      );
    }
    redirect(`/reparto?id=${encodeURIComponent(repartoId)}&flash=item_added`);
  }

  async function deliverSubmit(formData: FormData): Promise<void> {
    'use server';
    const repartoId = (formData.get('repartoId') ?? '').toString();
    const r = await markDeliveredAction(null, formData);
    if (!r.ok) {
      redirect(
        `/reparto?id=${encodeURIComponent(repartoId)}&flash=${encodeURIComponent(r.error)}`,
      );
    }
    redirect(`/reparto?id=${encodeURIComponent(repartoId)}&flash=delivered`);
  }

  // KPIs si hay reparto cargado.
  const kpis = detail
    ? {
        total: detail.items.length,
        entregados: detail.items.filter((it) => it.entregadoAt !== null).length,
        pendientes: detail.items.filter((it) => it.entregadoAt === null).length,
        unidadesEntregadas: detail.items.reduce((acc, it) => acc + it.qtyEntregada, 0),
      }
    : null;

  const itemColumns: readonly TableColumn<RepartoItem>[] = [
    {
      key: 'id',
      header: 'ID',
      cell: (it) => <code style={{ fontSize: 11 }}>{it.id}</code>,
    },
    {
      key: 'asig',
      header: 'ASIG',
      cell: (it) => <code style={{ fontSize: 11 }}>{it.stockAsignadoId}</code>,
    },
    {
      key: 'aentregar',
      header: 'A entregar',
      align: 'right',
      sortKey: (it) => it.qtyAEntregar,
      cell: (it) => <strong>{it.qtyAEntregar}</strong>,
    },
    {
      key: 'entregada',
      header: 'Entregado',
      align: 'right',
      sortKey: (it) => it.qtyEntregada,
      cell: (it) => <span>{it.qtyEntregada}</span>,
    },
    {
      key: 'estado',
      header: 'Estado',
      cell: (it) =>
        it.entregadoAt ? (
          <StatusBadge status="invoiced" label="entregado" />
        ) : (
          <StatusBadge status="pending" label="pendiente" />
        ),
    },
    {
      key: 'entregadoAt',
      header: 'Fecha',
      cell: (it) => (
        <span style={{ fontSize: 12, color: '#86868b' }}>
          {it.entregadoAt ? new Date(it.entregadoAt).toLocaleString('es-AR') : '—'}
        </span>
      ),
    },
    {
      key: 'accion',
      header: '',
      cell: (it) =>
        it.entregadoAt === null && detail ? (
          <form action={deliverSubmit} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="hidden" name="repartoId" value={detail.reparto.id} />
            <input type="hidden" name="repartoItemId" value={it.id} />
            <input
              name="qtyEntregada"
              type="number"
              min={1}
              step={1}
              defaultValue={it.qtyAEntregar}
              required
              style={{
                width: 70,
                padding: '4px 8px',
                border: '1px solid #d2d2d7',
                borderRadius: 8,
                fontSize: 12,
                fontFamily: 'inherit',
              }}
              data-testid={`rep-qty-${it.id}`}
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              data-testid={`rep-deliver-${it.id}`}
            >
              Entregar
            </Button>
          </form>
        ) : (
          <span style={{ fontSize: 12, color: '#1f7a33' }}>✓ entregado</span>
        ),
    },
  ];

  return (
    <section style={{ padding: '2rem', maxWidth: 1200, margin: '0 auto' }}>
      <header style={{ marginBottom: 20 }}>
        <h1 data-testid="reparto-heading" style={{ margin: 0, fontSize: 26, letterSpacing: '-0.022em' }}>
          Reparto
        </h1>
        <p style={{ margin: '4px 0 0', color: '#86868b', fontSize: 14 }}>
          Admin-only. I4: consume stock ASIG, NO vende. El tránsito dep 11 →
          dep 12 (Pablo) impacta stock al marcar delivered.
        </p>
      </header>

      {/* Flash */}
      {sp.flash === 'created' ? (
        <Card
          data-testid="rep-flash-created"
          style={{ background: '#e4f8e9', borderColor: '#1f7a33', color: '#1f7a33', marginBottom: 16 }}
          padded={false}
        >
          <div style={{ padding: 12 }}>✓ Reparto creado.</div>
        </Card>
      ) : null}
      {sp.flash === 'item_added' ? (
        <Card
          data-testid="rep-flash-item"
          style={{ background: '#e4f8e9', borderColor: '#1f7a33', color: '#1f7a33', marginBottom: 16 }}
          padded={false}
        >
          <div style={{ padding: 12 }}>✓ Item agregado al reparto.</div>
        </Card>
      ) : null}
      {sp.flash === 'delivered' ? (
        <Card
          data-testid="rep-flash-del"
          style={{ background: '#e4f8e9', borderColor: '#1f7a33', color: '#1f7a33', marginBottom: 16 }}
          padded={false}
        >
          <div style={{ padding: 12 }}>✓ Item marcado como entregado.</div>
        </Card>
      ) : null}
      {sp.flash &&
      sp.flash !== 'created' &&
      sp.flash !== 'item_added' &&
      sp.flash !== 'delivered' ? (
        <Card
          data-testid="rep-flash-err"
          style={{ background: '#fde5e4', borderColor: '#9b1a13', color: '#9b1a13', marginBottom: 16 }}
          padded={false}
        >
          <div style={{ padding: 12 }}>
            ⊗ Error: {sp.flash}
            {sp.flash_code ? ` (${sp.flash_code})` : ''}
          </div>
        </Card>
      ) : null}

      {/* Crear reparto */}
      <details open={!sp.id} style={{ marginBottom: 20 }}>
        <summary
          style={{
            cursor: 'pointer',
            fontWeight: 600,
            padding: '8px 0',
            fontSize: 14,
            color: '#49A2DA',
          }}
        >
          + Nuevo reparto
        </summary>
        <div style={{ marginTop: 12 }}>
          <Card data-testid="rep-form-card">
            <form action={createSubmit} style={{ display: 'grid', gap: 16 }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                  gap: 12,
                }}
              >
                <Input
                  name="ruta"
                  label="Ruta"
                  required
                  maxLength={64}
                  data-testid="rep-input-ruta"
                />
                <Input
                  name="choferId"
                  label="Chofer (opcional)"
                  maxLength={64}
                  data-testid="rep-input-chofer"
                />
                <Input
                  name="fechaSalida"
                  label="Fecha salida"
                  type="date"
                  required
                  data-testid="rep-input-fecha"
                />
              </div>
              <div>
                <Button type="submit" variant="primary" size="md" data-testid="rep-btn-crear">
                  Crear reparto
                </Button>
              </div>
            </form>
          </Card>
        </div>
      </details>

      {/* Buscador por id */}
      <form method="GET" action="/reparto" style={{ marginBottom: 20 }}>
        <Card title="Buscar reparto por ID" data-testid="rep-buscar-card">
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
            <div style={{ flex: 1 }}>
              <Input
                name="id"
                label="ID"
                defaultValue={sp.id ?? ''}
                placeholder="reparto-123"
                data-testid="rep-input-buscar"
              />
            </div>
            <Button type="submit" variant="primary" size="md" data-testid="rep-btn-buscar">
              Buscar
            </Button>
          </div>
        </Card>
      </form>

      {sp.id ? (
        detailErr ? (
          <ErrorState
            title="No pudimos cargar el reparto"
            description={`${detailErr.error}${detailErr.code ? ` [${detailErr.code}]` : ''}`}
            data-testid="rep-error"
          />
        ) : detail ? (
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
                <MetricCard label="Items total" value={kpis.total} data-testid="rep-metric-total" />
                <MetricCard
                  label="Entregados"
                  value={kpis.entregados}
                  deltaVariant="positive"
                  data-testid="rep-metric-entregados"
                />
                <MetricCard
                  label="Pendientes"
                  value={kpis.pendientes}
                  deltaVariant={kpis.pendientes > 0 ? 'negative' : 'neutral'}
                  data-testid="rep-metric-pend"
                />
                <MetricCard
                  label="Unidades entregadas"
                  value={kpis.unidadesEntregadas}
                  data-testid="rep-metric-units"
                />
              </div>
            ) : null}

            <Card
              title={`Reparto ${detail.reparto.id}`}
              subtitle={`Ruta ${detail.reparto.ruta} · Chofer ${detail.reparto.choferId ?? '—'} · Salida ${detail.reparto.fechaSalida}`}
              headerExtra={<StatusBadge status={detail.reparto.state} />}
              data-testid="rep-detail-card"
            >
              <details style={{ marginBottom: 20 }}>
                <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 14, color: '#49A2DA' }}>
                  + Agregar item
                </summary>
                <form
                  action={addItemSubmit}
                  style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12, alignItems: 'flex-end' }}
                >
                  <input type="hidden" name="repartoId" value={detail.reparto.id} />
                  <div style={{ flex: '1 1 220px' }}>
                    <Input
                      name="stockAsignadoId"
                      label="ASIG ID"
                      required
                      data-testid="rep-item-asig"
                    />
                  </div>
                  <div style={{ flex: '0 0 120px' }}>
                    <Input
                      name="qtyAEntregar"
                      label="Cantidad"
                      type="number"
                      min={1}
                      step={1}
                      required
                      data-testid="rep-item-qty"
                    />
                  </div>
                  <Button
                    type="submit"
                    variant="primary"
                    size="md"
                    data-testid="rep-item-add"
                  >
                    + Agregar
                  </Button>
                </form>
              </details>

              <h3 style={{ fontSize: 16, margin: '16px 0 12px' }}>
                Items ({detail.items.length})
              </h3>
              {detail.items.length === 0 ? (
                <EmptyState
                  title="Sin items"
                  description="Agregá items al reparto arriba."
                  data-testid="rep-items-empty"
                />
              ) : (
                <Table<RepartoItem>
                  rows={detail.items}
                  columns={itemColumns}
                  getRowKey={(it) => it.id}
                  sortable
                  caption="Items del reparto"
                  data-testid="rep-items-table"
                />
              )}
            </Card>
          </>
        ) : null
      ) : (
        <EmptyState
          title="Buscá o creá un reparto"
          description="Ingresá un ID arriba, o abrí 'Nuevo reparto' para empezar. GET /tx/repartos (lista completa) aún no está disponible."
          data-testid="rep-prompt"
          action={
            <Link href="/stock-asignado" style={{ textDecoration: 'none' }}>
              <Button variant="secondary" size="sm">
                Ver stock asignado →
              </Button>
            </Link>
          }
        />
      )}
    </section>
  );
}
