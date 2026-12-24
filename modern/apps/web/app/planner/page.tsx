import Link from 'next/link';
import type { PlannerBoard, PlannerCard, PlannerColumn } from '@shimano/shared';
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
} from '../../src/design-system';
import { DragDropBoard } from './DragDropBoard';

/**
 * R24 P5.C — /planner Kanban replicando visual legacy sobre App Shell.
 *
 * 5 columnas: lista_espera / oferta / ordenes / facturar / cobrado
 * (project_planner_kanban.md). Reglas de pintado heredadas del legacy
 * core/planner-compute-column.js:
 *
 *   1. any(line.qtyInvoiced > 0)    → 'facturar'
 *   2. state='confirmed' && docNum  → 'ordenes'
 *   3. state='confirmed' && !docNum → 'oferta'
 *   4. else                         → 'lista_espera'
 *
 * Drag-and-drop opt-in vía ?dnd=1 (client component separado).
 *
 * Reglas comerciales preservadas:
 *   - h1 fix (v1382): ex-ASIG post-split NO va 100% BO al confirmar.
 *   - Planner total vs SAP DocTotal (v1083): cards sólo suman
 *     lines.state='confirmed' si docNum existe (BO no suma a SAP).
 */

const COLUMN_LABELS: Record<PlannerColumn, string> = {
  lista_espera: 'Lista de espera',
  oferta: 'Oferta',
  ordenes: 'Órdenes',
  facturar: 'Facturar',
  cobrado: 'Cobrado',
};

const COLUMN_ORDER: readonly PlannerColumn[] = [
  'lista_espera',
  'oferta',
  'ordenes',
  'facturar',
  'cobrado',
];

interface PlannerPageSearch {
  readonly vendedor?: string;
  readonly from?: string;
  readonly to?: string;
  readonly dnd?: string;
}

function CardTile({ card }: { readonly card: PlannerCard }) {
  // Color-coded left border por tipo (preservado del legacy).
  const borderColor = card.hasBackorderLine
    ? '#ff9f0a'
    : card.hasAsigLine
      ? '#49A2DA'
      : '#34c759';

  const statusHint = card.hasBackorderLine ? 'BO' : card.hasAsigLine ? 'ASIG' : 'confirmed';

  return (
    <article
      className="planner-card"
      data-pedido-id={card.pedidoId}
      data-column={card.column}
      data-testid={`planner-card-${card.pedidoId}`}
      aria-label={`Pedido ${card.pedidoId.slice(0, 8)}`}
      style={{
        background: '#ffffff',
        border: '1px solid #e5e5ea',
        borderLeft: `3px solid ${borderColor}`,
        borderRadius: 10,
        padding: '10px 12px',
        marginBottom: 8,
        fontSize: 13,
        boxShadow: '0 1px 2px rgba(0,0,0,0.03)',
        transition: 'transform 180ms cubic-bezier(0.32, 0.72, 0, 1)',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'baseline',
          gap: 8,
        }}
      >
        <Link
          href={`/pedidos/${card.pedidoId}`}
          style={{ fontWeight: 600, color: '#1d1d1f', textDecoration: 'none' }}
        >
          {card.docNum ? `#${card.docNum}` : card.pedidoId.slice(0, 8)}
        </Link>
        <StatusBadge status={statusHint} />
      </div>
      <div style={{ marginTop: 6, color: '#1d1d1f' }}>{card.clienteId}</div>
      <div style={{ marginTop: 4, fontSize: 11, color: '#86868b' }}>
        {card.linesCount} líneas · {card.totalQtyOpen} u abiertas
      </div>
      <div style={{ marginTop: 2, fontSize: 11, color: '#86868b' }}>
        Vendedor: {card.vendedorId}
      </div>
    </article>
  );
}

export default async function PlannerPage({
  searchParams,
}: {
  readonly searchParams?: Promise<PlannerPageSearch>;
}) {
  const sp = (await searchParams) ?? {};
  const token = await getAuthToken();

  const qs = new URLSearchParams();
  if (sp.vendedor) qs.set('vendedor', sp.vendedor);
  if (sp.from) qs.set('from', sp.from);
  if (sp.to) qs.set('to', sp.to);
  const query = qs.toString();

  const result = await fetchApi<PlannerBoard>(`/planner${query ? `?${query}` : ''}`, { token });

  if (!result.ok) {
    return (
      <section style={{ padding: '2rem', maxWidth: 1400, margin: '0 auto' }}>
        <h1 data-testid="planner-heading-error">Planner Kanban</h1>
        <ErrorState
          title="No pudimos cargar el planner"
          description={`${result.error.error}${result.error.code ? ` [${result.error.code}]` : ''}`}
          data-testid="planner-error"
        />
      </section>
    );
  }

  const board = result.data;

  // KPIs: count por columna + total.
  const counts: Record<PlannerColumn, number> = {
    lista_espera: board.columns.lista_espera?.length ?? 0,
    oferta: board.columns.oferta?.length ?? 0,
    ordenes: board.columns.ordenes?.length ?? 0,
    facturar: board.columns.facturar?.length ?? 0,
    cobrado: board.columns.cobrado?.length ?? 0,
  };

  return (
    <section style={{ padding: '1.5rem', maxWidth: 1400, margin: '0 auto' }}>
      <header style={{ marginBottom: 20 }}>
        <h1
          data-testid="planner-heading"
          data-page="planner"
          style={{ margin: 0, fontSize: 26, letterSpacing: '-0.022em' }}
        >
          Planner Kanban
        </h1>
        <p style={{ margin: '4px 0 0', color: '#86868b', fontSize: 14 }}>
          {board.total} pedidos · columnas: {COLUMN_ORDER.length}
        </p>
      </header>

      {/* KPIs por columna */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: 12,
          marginBottom: 20,
        }}
      >
        <MetricCard label="Total" value={board.total} data-testid="planner-metric-total" />
        {COLUMN_ORDER.map((col) => (
          <MetricCard
            key={col}
            label={COLUMN_LABELS[col]}
            value={counts[col]}
            data-testid={`planner-metric-${col}`}
          />
        ))}
      </div>

      {/* Filtros */}
      <form method="get" style={{ marginBottom: 20 }}>
        <Card title="Filtros" data-testid="planner-filtros">
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
              gap: 12,
              alignItems: 'flex-end',
            }}
          >
            <Input
              name="vendedor"
              label="Vendedor"
              defaultValue={sp.vendedor ?? ''}
              placeholder="vendedor-1"
              data-testid="planner-filtro-vendedor"
            />
            <Input
              name="from"
              label="Desde"
              type="date"
              defaultValue={sp.from ?? ''}
              data-testid="planner-filtro-from"
            />
            <Input
              name="to"
              label="Hasta"
              type="date"
              defaultValue={sp.to ?? ''}
              data-testid="planner-filtro-to"
            />
            <Button type="submit" variant="primary" size="md" data-testid="planner-btn-filtrar">
              Filtrar
            </Button>
          </div>
        </Card>
      </form>

      {sp.dnd === '1' ? (
        <DragDropBoard
          initialColumns={board.columns as Record<PlannerColumn, readonly PlannerCard[]>}
          apiBaseUrl={process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787'}
        />
      ) : board.total === 0 ? (
        <EmptyState
          title="Sin pedidos"
          description="No hay pedidos para mostrar con los filtros actuales."
          data-testid="planner-empty"
        />
      ) : (
        <div
          role="list"
          aria-label="Columnas Kanban"
          data-testid="planner-board"
          style={{
            display: 'grid',
            gridTemplateColumns: `repeat(${COLUMN_ORDER.length}, minmax(220px, 1fr))`,
            gap: 12,
            overflowX: 'auto',
            paddingBottom: 8,
          }}
        >
          {COLUMN_ORDER.map((col) => {
            const cards = board.columns[col] ?? [];
            return (
              <div
                key={col}
                role="listitem"
                data-column={col}
                data-testid={`planner-column-${col}`}
                aria-label={`Columna ${COLUMN_LABELS[col]}`}
                style={{
                  background: '#f5f5f7',
                  padding: 12,
                  borderRadius: 14,
                  minHeight: 160,
                  border: '1px solid #e5e5ea',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    margin: '0 0 12px',
                  }}
                >
                  <h2
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                      color: '#86868b',
                      margin: 0,
                    }}
                  >
                    {COLUMN_LABELS[col]}
                  </h2>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      color: '#86868b',
                      background: '#ffffff',
                      borderRadius: 980,
                      padding: '2px 8px',
                      border: '1px solid #e5e5ea',
                    }}
                    data-testid={`planner-count-${col}`}
                  >
                    {cards.length}
                  </span>
                </div>
                {cards.length === 0 ? (
                  <p style={{ fontSize: 12, color: '#86868b', margin: 0 }}>Sin pedidos.</p>
                ) : (
                  cards.map((c) => <CardTile key={c.pedidoId} card={c} />)
                )}
              </div>
            );
          })}
        </div>
      )}

      <p style={{ marginTop: 16, fontSize: 12, color: '#86868b' }}>
        Agregá <code>?dnd=1</code> a la URL para habilitar drag-and-drop
        (cliente).
      </p>
    </section>
  );
}
