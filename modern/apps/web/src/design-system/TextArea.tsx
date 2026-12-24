/**
 * R24 P5.B — <TextArea> Shimano design-system.
 */

import type { TextareaHTMLAttributes, CSSProperties } from 'react';
import { useId } from 'react';
import { colors, radius, spacing, typography } from './tokens';

export interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  readonly label?: string;
  readonly hint?: string;
  readonly errorMessage?: string;
  readonly 'data-testid'?: string;
}

export function TextArea({
  label,
  hint,
  errorMessage,
  id,
  style,
  rows = 4,
  ...rest
}: TextAreaProps) {
  const autoId = useId();
  const taId = id ?? autoId;
  const hasError = !!errorMessage;

  const wrapperStyle: CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    gap: spacing.md,
    fontFamily: typography.fontFamily,
  };

  const taStyle: CSSProperties = {
    border: `1px solid ${hasError ? colors.danger : colors.borderLight}`,
    borderRadius: radius.sm,
    padding: `9px 12px`,
    background: colors.card,
    fontSize: typography.sizes.base,
    color: colors.text,
    fontFamily: typography.fontFamily,
    resize: 'vertical',
    ...style,
  };

  return (
    <div style={wrapperStyle}>
      {label ? (
        <label
          htmlFor={taId}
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
      <textarea
        id={taId}
        rows={rows}
        style={taStyle}
        aria-invalid={hasError || undefined}
        {...rest}
      />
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
