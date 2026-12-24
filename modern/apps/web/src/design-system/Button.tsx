/**
 * R24 P5.B — <Button> Shimano design-system.
 *
 * Variants: primary (Apple blue pill), secondary (card + border),
 * destructive (rojo), ghost (sin fondo).
 * Sizes: sm (32px), md (40px tap mobile OK), lg (48px).
 *
 * Server Component (no estado). Expone `data-testid` por defecto si
 * el caller lo pasa — util para Playwright.
 */

import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';
import {
  colors,
  radius,
  transition,
  typography,
} from './tokens';

export type ButtonVariant = 'primary' | 'secondary' | 'destructive' | 'ghost';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly leadingIcon?: ReactNode;
  readonly trailingIcon?: ReactNode;
  readonly fullWidth?: boolean;
  readonly 'data-testid'?: string;
}

const VARIANT_STYLES: Record<ButtonVariant, CSSProperties> = {
  primary: {
    background: colors.primary,
    color: '#ffffff',
    border: `1px solid ${colors.primary}`,
  },
  secondary: {
    background: colors.card,
    color: colors.text,
    border: `1px solid ${colors.borderLight}`,
  },
  destructive: {
    background: colors.danger,
    color: '#ffffff',
    border: `1px solid ${colors.danger}`,
  },
  ghost: {
    background: 'transparent',
    color: colors.primary,
    border: '1px solid transparent',
  },
};

const SIZE_STYLES: Record<ButtonSize, CSSProperties> = {
  sm: { padding: '6px 12px', fontSize: 12, minHeight: 32 },
  md: { padding: '9px 18px', fontSize: typography.sizes.base, minHeight: 40 },
  lg: { padding: '12px 24px', fontSize: typography.sizes.md, minHeight: 48 },
};

export function Button({
  variant = 'primary',
  size = 'md',
  leadingIcon,
  trailingIcon,
  fullWidth,
  style,
  children,
  type,
  ...rest
}: ButtonProps) {
  const base: CSSProperties = {
    borderRadius: radius.pill,
    fontFamily: typography.fontFamily,
    fontWeight: typography.weights.semibold,
    cursor: 'pointer',
    transition: `background ${transition.fast}, opacity ${transition.fast}`,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    width: fullWidth ? '100%' : undefined,
    letterSpacing: typography.letterSpacing.normal,
    ...VARIANT_STYLES[variant],
    ...SIZE_STYLES[size],
    ...style,
  };

  return (
    <button
      type={type ?? 'button'}
      data-variant={variant}
      data-size={size}
      style={base}
      {...rest}
    >
      {leadingIcon}
      {children}
      {trailingIcon}
    </button>
  );
}
