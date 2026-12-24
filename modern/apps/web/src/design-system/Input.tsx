/**
 * R24 P5.B — <Input> Shimano design-system.
 *
 * Input text estilizado con tokens Apple. Admite label opcional con
 * texto legible + hint/error + icono trailing.
 *
 * Server Component (sin hooks de estado). El efecto :focus se maneja via
 * CSS global en globals.css (.sv-input:focus-visible). No muta DOM
 * imperativamente (seria ventajoso pero forzaria 'use client').
 */

import type { InputHTMLAttributes, CSSProperties, ReactNode } from 'react';
import { useId } from 'react';
import {
  colors,
  radius,
  spacing,
  typography,
} from './tokens';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  readonly label?: string;
  readonly hint?: string;
  readonly errorMessage?: string;
  readonly trailing?: ReactNode;
  readonly leading?: ReactNode;
  readonly 'data-testid'?: string;
}

export function Input({
  label,
  hint,
  errorMessage,
  trailing,
  leading,
  style,
  id,
  className,
  ...rest
}: InputProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const hasError = !!errorMessage;

  const wrapperStyle: CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    gap: spacing.md,
    fontFamily: typography.fontFamily,
    color: colors.text,
  };

  const inputWrapStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: spacing.base,
    border: `1px solid ${hasError ? colors.danger : colors.borderLight}`,
    borderRadius: radius.sm,
    padding: `9px 12px`,
    background: colors.card,
    minHeight: 44,
  };

  const inputStyle: CSSProperties = {
    border: 0,
    outline: 0,
    flex: 1,
    fontSize: typography.sizes.base,
    color: colors.text,
    background: 'transparent',
    fontFamily: typography.fontFamily,
    width: '100%',
    ...style,
  };

  return (
    <div style={wrapperStyle}>
      {label ? (
        <label
          htmlFor={inputId}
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
      <div style={inputWrapStyle} data-has-error={hasError || undefined}>
        {leading}
        <input
          id={inputId}
          className={className}
          style={inputStyle}
          aria-invalid={hasError || undefined}
          aria-describedby={hasError ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined}
          {...rest}
        />
        {trailing}
      </div>
      {hint && !errorMessage ? (
        <span
          id={`${inputId}-hint`}
          style={{ fontSize: typography.sizes.sm, color: colors.textSecondary }}
        >
          {hint}
        </span>
      ) : null}
      {errorMessage ? (
        <span
          id={`${inputId}-error`}
          role="alert"
          style={{ fontSize: typography.sizes.sm, color: colors.danger }}
        >
          {errorMessage}
        </span>
      ) : null}
    </div>
  );
}
