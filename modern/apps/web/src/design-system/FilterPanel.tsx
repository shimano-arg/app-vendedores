/**
 * R24 P5.B — <FilterPanel> Shimano design-system.
 *
 * Contenedor horizontal (desktop) o apilado (mobile) para filtros de
 * tabla / listado. Agnostico del tipo de filtro — el caller renderiza
 * su propio Select/SearchInput como `children`.
 */

import type { ReactNode, HTMLAttributes, CSSProperties } from 'react';
import { colors, radius, spacing, typography } from './tokens';

export interface FilterPanelProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  readonly title?: ReactNode;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
  readonly 'data-testid'?: string;
}

export function FilterPanel({
  title = 'Filtros',
  actions,
  children,
  style,
  ...rest
}: FilterPanelProps) {
  const base: CSSProperties = {
    background: colors.card,
    border: `1px solid ${colors.border}`,
    borderRadius: radius.lg,
    padding: spacing['2xl'],
    display: 'flex',
    flexDirection: 'column',
    gap: spacing.xl,
    fontFamily: typography.fontFamily,
    ...style,
  };

  const headerStyle: CSSProperties = {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.lg,
  };

  const bodyStyle: CSSProperties = {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
    gap: spacing.xl,
  };

  return (
    <div style={base} {...rest}>
      <div style={headerStyle}>
        <h3
          style={{
            margin: 0,
            fontSize: typography.sizes.sm,
            fontWeight: typography.weights.semibold,
            textTransform: 'uppercase',
            color: colors.textSecondary,
            letterSpacing: typography.letterSpacing.wide,
          }}
        >
          {title}
        </h3>
        {actions}
      </div>
      <div style={bodyStyle}>{children}</div>
    </div>
  );
}
