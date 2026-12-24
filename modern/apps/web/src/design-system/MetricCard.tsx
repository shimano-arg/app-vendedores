/**
 * R24 P5.B — <MetricCard> Shimano design-system.
 *
 * Card compacto para KPIs (dashboards). Valor grande + label + delta
 * opcional con variant semantica.
 */

import type { ReactNode, HTMLAttributes, CSSProperties } from 'react';
import { colors, radius, shadow, spacing, typography } from './tokens';

export interface MetricCardProps extends HTMLAttributes<HTMLDivElement> {
  readonly label: ReactNode;
  readonly value: ReactNode;
  readonly delta?: ReactNode;
  readonly deltaVariant?: 'positive' | 'negative' | 'neutral';
  readonly hint?: ReactNode;
  readonly 'data-testid'?: string;
}

const DELTA_COLOR: Record<NonNullable<MetricCardProps['deltaVariant']>, string> = {
  positive: colors.success,
  negative: colors.danger,
  neutral: colors.textSecondary,
};

export function MetricCard({
  label,
  value,
  delta,
  deltaVariant = 'neutral',
  hint,
  style,
  ...rest
}: MetricCardProps) {
  const base: CSSProperties = {
    background: colors.card,
    border: `1px solid ${colors.border}`,
    borderRadius: radius.lg,
    padding: spacing['3xl'],
    boxShadow: shadow.sm,
    fontFamily: typography.fontFamily,
    display: 'flex',
    flexDirection: 'column',
    gap: spacing.base,
    minWidth: 180,
    ...style,
  };

  return (
    <div data-metric-variant={deltaVariant} style={base} {...rest}>
      <span
        style={{
          fontSize: typography.sizes.sm,
          color: colors.textSecondary,
          fontWeight: typography.weights.semibold,
          letterSpacing: typography.letterSpacing.wide,
          textTransform: 'uppercase',
        }}
      >
        {label}
      </span>
      <strong
        style={{
          fontSize: typography.sizes.xl,
          letterSpacing: typography.letterSpacing.tight,
          color: colors.text,
        }}
      >
        {value}
      </strong>
      {delta ? (
        <span
          style={{
            fontSize: typography.sizes.sm,
            color: DELTA_COLOR[deltaVariant],
            fontWeight: typography.weights.semibold,
          }}
        >
          {delta}
        </span>
      ) : null}
      {hint ? (
        <span style={{ fontSize: typography.sizes.sm, color: colors.textSecondary }}>{hint}</span>
      ) : null}
    </div>
  );
}
