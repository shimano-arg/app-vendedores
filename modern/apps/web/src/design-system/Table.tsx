/**
 * R24 P5.B — <Table> Shimano design-system.
 *
 * Tabla responsive mobile-first (hereda `.sv-table-wrap` de globals.css).
 * Genericamente tipada por fila (`T`). Soporta:
 *  - columnas con `header` + `cell(row)` + `sortKey?`.
 *  - sort client-side (opcional, via `sortable`).
 *  - paginacion client-side (`pagination`).
 *  - render de estados vacios / de error externos.
 *
 * Client Component para manejar sort/paginacion locales.
 */

'use client';

import {
  useMemo,
  useState,
  type ReactNode,
  type CSSProperties,
} from 'react';
import { colors, radius, spacing, typography } from './tokens';

export interface TableColumn<T> {
  readonly key: string;
  readonly header: ReactNode;
  readonly cell: (row: T, rowIndex: number) => ReactNode;
  readonly sortKey?: (row: T) => string | number;
  readonly align?: 'left' | 'center' | 'right';
  readonly width?: string | number;
}

export interface TableProps<T> {
  readonly rows: readonly T[];
  readonly columns: readonly TableColumn<T>[];
  readonly getRowKey: (row: T, index: number) => string;
  readonly sortable?: boolean;
  readonly pageSize?: number;
  readonly caption?: ReactNode;
  readonly empty?: ReactNode;
  readonly 'data-testid'?: string;
}

export function Table<T>({
  rows,
  columns,
  getRowKey,
  sortable = false,
  pageSize,
  caption,
  empty,
  'data-testid': testId = 'sv-table',
}: TableProps<T>) {
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(0);

  const sortedRows = useMemo(() => {
    if (!sortable || !sortKey) return rows;
    const col = columns.find((c) => c.key === sortKey);
    if (!col || !col.sortKey) return rows;
    const copy = [...rows];
    copy.sort((a, b) => {
      const av = col.sortKey!(a);
      const bv = col.sortKey!(b);
      if (av < bv) return sortDir === 'asc' ? -1 : 1;
      if (av > bv) return sortDir === 'asc' ? 1 : -1;
      return 0;
    });
    return copy;
  }, [rows, sortable, sortKey, sortDir, columns]);

  const pagedRows = useMemo(() => {
    if (!pageSize) return sortedRows;
    const start = page * pageSize;
    return sortedRows.slice(start, start + pageSize);
  }, [sortedRows, pageSize, page]);

  const totalPages = pageSize ? Math.ceil(sortedRows.length / pageSize) : 1;

  const tableStyle: CSSProperties = {
    width: '100%',
    borderCollapse: 'collapse',
    fontFamily: typography.fontFamily,
    fontSize: typography.sizes.base,
    background: colors.card,
    borderRadius: radius.lg,
    overflow: 'hidden',
  };

  const thStyle: CSSProperties = {
    textAlign: 'left',
    padding: `${spacing.lg} ${spacing.xl}`,
    borderBottom: `1px solid ${colors.border}`,
    color: colors.textSecondary,
    fontSize: typography.sizes.sm,
    fontWeight: typography.weights.semibold,
    letterSpacing: typography.letterSpacing.wide,
    textTransform: 'uppercase',
    background: colors.bgSecondary,
    userSelect: 'none',
  };

  const tdStyle: CSSProperties = {
    padding: `${spacing.lg} ${spacing.xl}`,
    borderBottom: `1px solid ${colors.border}`,
    color: colors.text,
  };

  const toggleSort = (key: string) => {
    if (!sortable) return;
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  if (rows.length === 0 && empty) {
    return <>{empty}</>;
  }

  return (
    <div className="sv-table-wrap" data-testid={testId}>
      <table style={tableStyle}>
        {caption ? (
          <caption className="sv-visually-hidden">{caption}</caption>
        ) : null}
        <thead>
          <tr>
            {columns.map((col) => (
              <th
                key={col.key}
                style={{ ...thStyle, textAlign: col.align ?? 'left', width: col.width, cursor: sortable && col.sortKey ? 'pointer' : 'default' }}
                scope="col"
                aria-sort={
                  sortKey === col.key
                    ? sortDir === 'asc'
                      ? 'ascending'
                      : 'descending'
                    : undefined
                }
                onClick={() => col.sortKey && toggleSort(col.key)}
              >
                {col.header}
                {sortable && col.sortKey && sortKey === col.key
                  ? sortDir === 'asc'
                    ? ' ↑'
                    : ' ↓'
                  : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {pagedRows.map((row, idx) => (
            <tr key={getRowKey(row, idx)} data-testid={`${testId}-row-${idx}`}>
              {columns.map((col) => (
                <td
                  key={col.key}
                  style={{ ...tdStyle, textAlign: col.align ?? 'left' }}
                >
                  {col.cell(row, idx)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      {pageSize && totalPages > 1 ? (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: `${spacing.lg} ${spacing.xl}`,
            borderTop: `1px solid ${colors.border}`,
            fontSize: typography.sizes.sm,
            color: colors.textSecondary,
          }}
        >
          <span>
            Pagina {page + 1} de {totalPages} ({sortedRows.length} filas)
          </span>
          <div style={{ display: 'flex', gap: spacing.base }}>
            <button
              type="button"
              disabled={page === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              data-testid={`${testId}-prev`}
              className="sv-btn"
            >
              Anterior
            </button>
            <button
              type="button"
              disabled={page >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              data-testid={`${testId}-next`}
              className="sv-btn"
            >
              Siguiente
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
