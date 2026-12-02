/**
 * R24 P5.B — <StatusBadge> Shimano design-system.
 *
 * Variante del Badge con pintado por "estado funcional" (pedido,
 * pedido_estado, backorder, etc.) en vez de variant generica.
 * Mapeo inicial basado en los estados que exhibe el legacy
 * (confirmed/ASIG/pending/draft/cancelled) — ampliable.
 */

import type { CSSProperties } from 'react';
import { Badge, type BadgeVariant } from './Badge';

export type FunctionalStatus =
  | 'draft'
  | 'pending'
  | 'confirmed'
  | 'ASIG'
  | 'BO'
  | 'cancelled'
  | 'invoiced'
  | 'paid'
  | 'overdue'
  | 'unknown';

const STATUS_TO_VARIANT: Record<FunctionalStatus, BadgeVariant> = {
  draft: 'neutral',
  pending: 'warning',
  confirmed: 'info',
  ASIG: 'info',
  BO: 'warning',
  cancelled: 'danger',
  invoiced: 'success',
  paid: 'success',
  overdue: 'danger',
  unknown: 'neutral',
};

const STATUS_LABEL: Record<FunctionalStatus, string> = {
  draft: 'Borrador',
  pending: 'Pendiente',
  confirmed: 'Confirmado',
  ASIG: 'Asignado',
  BO: 'Backorder',
  cancelled: 'Cancelado',
  invoiced: 'Facturado',
  paid: 'Pagado',
  overdue: 'Vencido',
  unknown: 'Desconocido',
};

export interface StatusBadgeProps {
  readonly status: FunctionalStatus | string;
  readonly label?: string;
  readonly style?: CSSProperties;
  readonly 'data-testid'?: string;
}

export function StatusBadge({ status, label, style, 'data-testid': testId }: StatusBadgeProps) {
  const normalized: FunctionalStatus = (STATUS_TO_VARIANT as Record<string, BadgeVariant>)[status]
    ? (status as FunctionalStatus)
    : 'unknown';
  const variant = STATUS_TO_VARIANT[normalized];
  const text = label ?? STATUS_LABEL[normalized] ?? status;

  return (
    <Badge variant={variant} data-status={status} data-testid={testId} style={style}>
      {text}
    </Badge>
  );
}
