/**
 * R24 P5.B — <Badge> Shimano design-system.
 *
 * Pill pequeña con variant semantica (info/success/warning/danger).
 * Server Component.
 */

import type { HTMLAttributes, ReactNode, CSSProperties } from 'react';
import { colors, radius, typography } from './tokens';

export type BadgeVariant = 'info' | 'success' | 'warning' | 'danger' | 'neutral';

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  readonly variant?: BadgeVariant;
  readonly children?: ReactNode;
  readonly 'data-testid'?: string;
}

const VARIANT_BG: Record<BadgeVariant, { bg: string; color: string }> = {
  info: { bg: '#e8f3fc', color: '#2378b2' },
  success: { bg: '#e4f8e9', color: '#1f7a33' },
  warning: { bg: '#fff3dd', color: '#a85f00' },
  danger: { bg: '#fde5e4', color: '#9b1a13' },
  neutral: { bg: colors.bgSecondary, color: colors.textSecondary },
};

export function Badge({
  variant = 'info',
  children,
  style,
  ...rest
}: BadgeProps) {
  const palette = VARIANT_BG[variant];
  const base: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '2px 8px',
    fontSize: typography.sizes.sm,
    fontWeight: typography.weights.semibold,
    borderRadius: radius.pill,
    background: palette.bg,
    color: palette.color,
    letterSpacing: '0.02em',
    fontFamily: typography.fontFamily,
    ...style,
  };
  return (
    <span data-variant={variant} style={base} {...rest}>
      {children}
    </span>
  );
}
