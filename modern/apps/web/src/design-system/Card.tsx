/**
 * R24 P5.B — <Card> Shimano design-system.
 *
 * Card neutro con padding generoso + borde suave + sombra sutil (look
 * Apple v653). Admite header + body + footer slots por composicion.
 */

import type { HTMLAttributes, ReactNode, CSSProperties } from 'react';
import { colors, radius, shadow, spacing, typography } from './tokens';

export interface CardProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  readonly title?: ReactNode;
  readonly subtitle?: ReactNode;
  readonly headerExtra?: ReactNode;
  readonly footer?: ReactNode;
  readonly children?: ReactNode;
  readonly padded?: boolean;
  readonly 'data-testid'?: string;
}

export function Card({
  title,
  subtitle,
  headerExtra,
  footer,
  padded = true,
  children,
  style,
  ...rest
}: CardProps) {
  const base: CSSProperties = {
    background: colors.card,
    border: `1px solid ${colors.border}`,
    borderRadius: radius.lg,
    boxShadow: shadow.sm,
    fontFamily: typography.fontFamily,
    color: colors.text,
    ...style,
  };

  const headerStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.lg,
    padding: `${spacing['2xl']} ${spacing['3xl']}`,
    borderBottom: `1px solid ${colors.border}`,
  };

  const bodyStyle: CSSProperties = padded
    ? { padding: spacing['3xl'] }
    : {};

  const footerStyle: CSSProperties = {
    padding: `${spacing.xl} ${spacing['3xl']}`,
    borderTop: `1px solid ${colors.border}`,
    background: colors.bgSecondary,
    borderBottomLeftRadius: radius.lg,
    borderBottomRightRadius: radius.lg,
  };

  return (
    <div style={base} {...rest}>
      {title || subtitle || headerExtra ? (
        <div style={headerStyle}>
          <div>
            {title ? (
              <div
                style={{
                  fontSize: typography.sizes.lg,
                  fontWeight: typography.weights.bold,
                  letterSpacing: typography.letterSpacing.tight,
                }}
              >
                {title}
              </div>
            ) : null}
            {subtitle ? (
              <div style={{ fontSize: typography.sizes.base, color: colors.textSecondary }}>
                {subtitle}
              </div>
            ) : null}
          </div>
          {headerExtra}
        </div>
      ) : null}
      <div style={bodyStyle}>{children}</div>
      {footer ? <div style={footerStyle}>{footer}</div> : null}
    </div>
  );
}
