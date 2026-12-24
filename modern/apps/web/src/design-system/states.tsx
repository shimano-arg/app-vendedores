/**
 * R24 P5.B — Estados compartidos (loading / empty / error).
 *
 * Tres variants de estado reusables en todas las tablas / listados /
 * formularios del shell.
 */

import type { ReactNode, CSSProperties } from 'react';
import { colors, radius, spacing, typography } from './tokens';

const baseContainer: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: spacing.lg,
  padding: `${spacing['4xl']} ${spacing['3xl']}`,
  background: colors.card,
  border: `1px solid ${colors.border}`,
  borderRadius: radius.lg,
  textAlign: 'center',
  fontFamily: typography.fontFamily,
};

export interface LoadingStateProps {
  readonly label?: ReactNode;
  readonly 'data-testid'?: string;
}

export function LoadingState({
  label = 'Cargando…',
  'data-testid': testId = 'loading-state',
}: LoadingStateProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid={testId}
      style={baseContainer}
    >
      <div
        aria-hidden
        style={{
          width: 32,
          height: 32,
          borderRadius: '50%',
          border: `3px solid ${colors.border}`,
          borderTopColor: colors.primary,
          animation: 'svSpin 900ms linear infinite',
        }}
      />
      <span style={{ color: colors.textSecondary, fontSize: typography.sizes.base }}>
        {label}
      </span>
      <style>{`@keyframes svSpin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

export interface EmptyStateProps {
  readonly title?: ReactNode;
  readonly description?: ReactNode;
  readonly action?: ReactNode;
  readonly icon?: ReactNode;
  readonly 'data-testid'?: string;
}

export function EmptyState({
  title = 'Sin resultados',
  description,
  action,
  icon,
  'data-testid': testId = 'empty-state',
}: EmptyStateProps) {
  return (
    <div data-testid={testId} style={baseContainer}>
      {icon}
      <h3
        style={{
          margin: 0,
          fontSize: typography.sizes.lg,
          fontWeight: typography.weights.bold,
          letterSpacing: typography.letterSpacing.tight,
          color: colors.text,
        }}
      >
        {title}
      </h3>
      {description ? (
        <p
          style={{
            margin: 0,
            color: colors.textSecondary,
            maxWidth: 420,
          }}
        >
          {description}
        </p>
      ) : null}
      {action}
    </div>
  );
}

export interface ErrorStateProps {
  readonly title?: ReactNode;
  readonly description?: ReactNode;
  readonly action?: ReactNode;
  readonly 'data-testid'?: string;
}

export function ErrorState({
  title = 'Algo salió mal',
  description,
  action,
  'data-testid': testId = 'error-state',
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      data-testid={testId}
      style={{ ...baseContainer, borderColor: colors.danger }}
    >
      <h3
        style={{
          margin: 0,
          fontSize: typography.sizes.lg,
          fontWeight: typography.weights.bold,
          color: colors.danger,
        }}
      >
        {title}
      </h3>
      {description ? (
        <p style={{ margin: 0, color: colors.textSecondary, maxWidth: 420 }}>{description}</p>
      ) : null}
      {action}
    </div>
  );
}
