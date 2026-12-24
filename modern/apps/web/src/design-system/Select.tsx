/**
 * R24 P5.B — <Select> Shimano design-system.
 */

import type { SelectHTMLAttributes, CSSProperties, ReactNode } from 'react';
import { useId } from 'react';
import { colors, radius, spacing, typography } from './tokens';

export interface SelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  readonly label?: string;
  readonly hint?: string;
  readonly errorMessage?: string;
  readonly options?: readonly SelectOption[];
  readonly children?: ReactNode;
  readonly 'data-testid'?: string;
}

export function Select({
  label,
  hint,
  errorMessage,
  options,
  children,
  id,
  style,
  ...rest
}: SelectProps) {
  const autoId = useId();
  const selectId = id ?? autoId;
  const hasError = !!errorMessage;

  const wrapperStyle: CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    gap: spacing.md,
    fontFamily: typography.fontFamily,
  };

  const selectStyle: CSSProperties = {
    border: `1px solid ${hasError ? colors.danger : colors.borderLight}`,
    borderRadius: radius.sm,
    padding: `9px 12px`,
    background: colors.card,
    fontSize: typography.sizes.base,
    color: colors.text,
    fontFamily: typography.fontFamily,
    minHeight: 44,
    ...style,
  };

  return (
    <div style={wrapperStyle}>
      {label ? (
        <label
          htmlFor={selectId}
          style={{
            fontSize: typography.sizes.sm,
            color: colors.textSecondary,
            fontWeight: typography.weights.semibold,
            letterSpacing: typography.letterSpacing.wide,
            textTransform: 'uppercase',
          }}
        >
          {label}
        </label>
      ) : null}
      <select
        id={selectId}
        style={selectStyle}
        aria-invalid={hasError || undefined}
        {...rest}
      >
        {options
          ? options.map((o) => (
              <option key={o.value} value={o.value} disabled={o.disabled}>
                {o.label}
              </option>
            ))
          : children}
      </select>
      {hint && !errorMessage ? (
        <span style={{ fontSize: typography.sizes.sm, color: colors.textSecondary }}>{hint}</span>
      ) : null}
      {errorMessage ? (
        <span role="alert" style={{ fontSize: typography.sizes.sm, color: colors.danger }}>
          {errorMessage}
        </span>
      ) : null}
    </div>
  );
}
