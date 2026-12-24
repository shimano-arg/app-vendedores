'use client';

import { useState, useCallback, type DragEvent } from 'react';
import type { PlannerCard, PlannerColumn } from '@shimano/shared';

/**
 * R20 Frente C §11 — Planner drag-drop client-side desde navegador.
 *
 * Reemplaza el render estatico de /planner page.tsx cuando se activa
 * drag-drop. Cada card es `draggable=true`; al soltar en otra columna,
 * dispara PUT /planner/positions (overlay por usuario).
 *
 * Reglas:
 *   - El drag persiste via API con `columnOverride` + `positionIndex`.
 *   - El cambio es PER-USUARIO (planner_positions overlay R19 Frente B).
 *   - Solo el usuario que arrastro ve la card en la nueva columna; la
 *     base de datos de pedidos NO cambia state.
 *
 * E2E:
 *   - Elementos con `draggable="true"` + `data-pedido-id` para Playwright
 *     `page.dragAndDrop(sourceSelector, targetSelector)`.
 *   - Columnas con `data-drop-target` para identificar destino.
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

// Map UI column -> columnOverride enum aceptado por el API.
// El API usa enum: ['oferta','pending','confirmado','asig','facturar','entregado'].
const UI_TO_OVERRIDE: Record<PlannerColumn, string> = {
  lista_espera: 'pending',
  oferta: 'oferta',
  ordenes: 'confirmado',
  facturar: 'facturar',
  cobrado: 'entregado',
};

export interface DragDropBoardProps {
  readonly initialColumns: Record<PlannerColumn, readonly PlannerCard[]>;
  readonly apiBaseUrl: string;
}

export function DragDropBoard({ initialColumns, apiBaseUrl }: DragDropBoardProps) {
  const [columns, setColumns] = useState<Record<PlannerColumn, PlannerCard[]>>(
    () => ({
      lista_espera: [...(initialColumns.lista_espera ?? [])],
      oferta: [...(initialColumns.oferta ?? [])],
      ordenes: [...(initialColumns.ordenes ?? [])],
      facturar: [...(initialColumns.facturar ?? [])],
      cobrado: [...(initialColumns.cobrado ?? [])],
    }),
  );
  const [status, setStatus] = useState<string>('');

  const onDragStart = useCallback(
    (e: DragEvent<HTMLElement>, pedidoId: string, fromCol: PlannerColumn) => {
      e.dataTransfer.setData('text/plain', JSON.stringify({ pedidoId, fromCol }));
      e.dataTransfer.effectAllowed = 'move';
    },
    [],
  );

  const onDragOver = useCallback((e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  }, []);

  const persist = useCallback(
    async (pedidoId: string, toCol: PlannerColumn, positionIndex: number) => {
      try {
        const res = await fetch(`${apiBaseUrl}/planner/positions`, {
          method: 'PUT',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pedidoId,
            columnOverride: UI_TO_OVERRIDE[toCol],
            positionIndex,
          }),
        });
        if (!res.ok) {
          setStatus(`persist_failed_${res.status}`);
          return false;
        }
        setStatus(`persisted_${pedidoId}`);
        return true;
      } catch {
        setStatus('persist_failed_network');
        return false;
      }
    },
    [apiBaseUrl],
  );

  const onDrop = useCallback(
    async (e: DragEvent<HTMLElement>, toCol: PlannerColumn) => {
      e.preventDefault();
      const raw = e.dataTransfer.getData('text/plain');
      if (!raw) return;
      let payload: { pedidoId: string; fromCol: PlannerColumn };
      try {
        payload = JSON.parse(raw);
      } catch {
        return;
      }
      if (payload.fromCol === toCol) return;
      setColumns((prev) => {
        const next = { ...prev };
        const card = prev[payload.fromCol].find((c) => c.pedidoId === payload.pedidoId);
        if (!card) return prev;
        next[payload.fromCol] = prev[payload.fromCol].filter(
          (c) => c.pedidoId !== payload.pedidoId,
        );
        next[toCol] = [...prev[toCol], { ...card, column: toCol }];
        return next;
      });
      await persist(payload.pedidoId, toCol, columns[toCol].length);
    },
    [columns, persist],
  );

  return (
    <div>
      <div
        data-test-id="drag-drop-status"
        aria-live="polite"
        style={{ fontSize: 12, color: '#6b7280', marginBottom: 8 }}
      >
        {status || 'idle'}
      </div>
      <div
        role="list"
        aria-label="Columnas Kanban (drag-drop)"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(5, minmax(220px, 1fr))',
          gap: '0.75rem',
          overflowX: 'auto',
        }}
      >
        {COLUMN_ORDER.map((col) => {
          const cards = columns[col];
          return (
            <div
              key={col}
              role="listitem"
              data-column={col}
              data-drop-target={col}
              onDragOver={onDragOver}
              onDrop={(e) => {
                void onDrop(e, col);
              }}
              aria-label={`Columna ${COLUMN_LABELS[col]}`}
              style={{
                background: '#f3f4f6',
                padding: '0.75rem',
                borderRadius: 8,
                minHeight: 160,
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
                <span style={{ color: '#6b7280', fontWeight: 400 }}>
                  ({cards.length})
                </span>
              </h2>
              {cards.length === 0 ? (
                <p
                  data-empty-column={col}
                  style={{ fontSize: 12, color: '#9ca3af' }}
                >
                  Sin pedidos.
                </p>
              ) : (
                cards.map((c) => (
                  <article
                    key={c.pedidoId}
                    className="planner-card"
                    data-pedido-id={c.pedidoId}
                    data-column={col}
                    draggable
                    onDragStart={(e) => onDragStart(e, c.pedidoId, col)}
                    style={{
                      background: 'white',
                      border: '1px solid #e5e7eb',
                      borderLeft: '3px solid #10b981',
                      borderRadius: 6,
                      padding: '0.5rem 0.75rem',
                      marginBottom: 8,
                      fontSize: 13,
                      cursor: 'grab',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'baseline',
                      }}
                    >
                      <span style={{ fontWeight: 600, color: '#111827' }}>
                        {c.docNum ? `#${c.docNum}` : c.pedidoId.slice(0, 8)}
                      </span>
                      <span style={{ fontSize: 11, color: '#6b7280' }}>
                        {c.source}
                      </span>
                    </div>
                    <div style={{ marginTop: 4, color: '#374151' }}>
                      {c.clienteId}
                    </div>
                    <div style={{ marginTop: 4, fontSize: 11, color: '#6b7280' }}>
                      {c.linesCount} líneas · {c.totalQtyOpen} u abiertas
                    </div>
                  </article>
                ))
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
