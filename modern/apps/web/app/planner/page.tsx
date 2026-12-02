import Link from 'next/link';
import type { PlannerBoard, PlannerCard, PlannerColumn } from '@shimano/shared';
import { fetchApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import { ErrorPanel, Empty } from '../components/Feedback';
import { DragDropBoard } from './DragDropBoard';

/**
 * R18 §11 — Pantalla /planner (Server Component).
 *
 * Kanban Board consumiendo GET /planner (Hono). Agrupa cards en 5 columnas:
 *   lista_espera, oferta, ordenes, facturar, cobrado
 *
 * Reglas (importadas del legacy core/planner-compute-column.js):
 *   1. any(line.qtyInvoiced > 0)    → 'facturar'
 *   2. state='confirmed' && docNum  → 'ordenes'
 *   3. state='confirmed' && !docNum → 'oferta'
 *   4. else                         → 'lista_espera'
 *
 * Diff legacy↔modern (R18 §12):
 *   - Legacy index.html usaba drag/drop HTML5 nativo + Firestore writes.
 *   - Modern: layout en grilla CSS; drag/drop opcional (POST /planner/move
 *     delegado al endpoint PATCH /tx/pedidos/:id — no auto-persist mientras
 *     el schema PG no incluya plannerStage).
 *
 * Scoping: backend filtra por vendorKey del JWT (asserVendorScope). Admin
 * puede ver todo si no pasa ?vendedor=.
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
  // R20 §11: ?dnd=1 activa drag-drop client-side desde navegador.
  readonly dnd?: string;
}

function CardTile({ card }: { readonly card: PlannerCard }) {
  return (
    <article
      className="planner-card"
      data-pedido-id={card.pedidoId}
      data-column={card.column}
      aria-label={`Pedido ${card.pedidoId.slice(0, 8)}`}
      style={{
        background: 'white',
        border: '1px solid var(--border-color, #e5e7eb)',
        borderLeft: card.hasBackorderLine
          ? '3px solid #f59e0b'
          : card.hasAsigLine
          ? '3px solid #3b82f6'
          : '3px solid #10b981',
        borderRadius: 6,
        padding: '0.5rem 0.75rem',
        marginBottom: 8,
        fontSize: 13,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <Link href={`/pedidos/${card.pedidoId}`} style={{ fontWeight: 600, color: '#111827' }}>
          {card.docNum ? `#${card.docNum}` : card.pedidoId.slice(0, 8)}
        </Link>
        <span style={{ fontSize: 11, color: '#6b7280' }}>{card.source}</span>
      </div>
      <div style={{ marginTop: 4, color: '#374151' }}>{card.clienteId}</div>
      <div style={{ marginTop: 4, fontSize: 11, color: '#6b7280' }}>
        {card.linesCount} líneas · {card.totalQtyOpen} u abiertas
      </div>
      <div style={{ marginTop: 2, fontSize: 11, color: '#6b7280' }}>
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
      <ErrorPanel
        title="Planner Kanban"
        status={result.error.status}
        error={result.error.error}
        code={result.error.code}
        testId="planner-heading-error"
      />
    );
  }

  const board = result.data;

  return (
    <section style={{ padding: '1.5rem' }}>
      <header style={{ marginBottom: '1rem' }}>
        <h1
          data-testid="planner-heading"
          data-page="planner"
          style={{ fontSize: 24, fontWeight: 700 }}
        >
          Planner Kanban
        </h1>
        <p style={{ fontSize: 13, color: '#6b7280', margin: '0.25rem 0 0' }}>
          {board.total} pedidos · columnas: {COLUMN_ORDER.length}
        </p>
        <form method="get" style={{ marginTop: '0.75rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <input
            name="vendedor"
            placeholder="Vendedor"
            defaultValue={sp.vendedor ?? ''}
            style={{ padding: '0.25rem 0.5rem', border: '1px solid #e5e7eb', borderRadius: 4 }}
          />
          <input
            name="from"
            type="date"
            defaultValue={sp.from ?? ''}
            style={{ padding: '0.25rem 0.5rem', border: '1px solid #e5e7eb', borderRadius: 4 }}
          />
          <input
            name="to"
            type="date"
            defaultValue={sp.to ?? ''}
            style={{ padding: '0.25rem 0.5rem', border: '1px solid #e5e7eb', borderRadius: 4 }}
          />
          <button type="submit" style={{ padding: '0.25rem 0.75rem', background: '#111827', color: 'white', borderRadius: 4 }}>
            Filtrar
          </button>
        </form>
      </header>

      {sp.dnd === '1' ? (
        <DragDropBoard
          initialColumns={board.columns as Record<PlannerColumn, readonly PlannerCard[]>}
          apiBaseUrl={process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787'}
        />
      ) : board.total === 0 ? (
        <Empty>No hay pedidos para mostrar con los filtros actuales.</Empty>
      ) : (
        <div
          role="list"
          aria-label="Columnas Kanban"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(5, minmax(220px, 1fr))',
            gap: '0.75rem',
            overflowX: 'auto',
          }}
        >
          {COLUMN_ORDER.map((col) => {
            const cards = board.columns[col] ?? [];
            return (
              <div
                key={col}
                role="listitem"
                data-column={col}
                aria-label={`Columna ${COLUMN_LABELS[col]}`}
                style={{
                  background: '#f3f4f6',
                  padding: '0.75rem',
                  borderRadius: 8,
                  minHeight: 120,
                }}
              >
                <h2
                  style={{
                    fontSize: 13,
                    fontWeight: 600,
                    textTransform: 'uppercase',
                    letterSpacing: '0.05em',
                    color: '#374151',
                    margin: '0 0 0.75rem',
                  }}
                >
                  {COLUMN_LABELS[col]}{' '}
                  <span style={{ color: '#6b7280', fontWeight: 400 }}>({cards.length})</span>
                </h2>
                {cards.length === 0 ? (
                  <p style={{ fontSize: 12, color: '#9ca3af' }}>Sin pedidos.</p>
                ) : (
                  cards.map((c) => <CardTile key={c.pedidoId} card={c} />)
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
