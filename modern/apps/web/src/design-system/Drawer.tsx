/**
 * R24 P5.B — <Drawer> Shimano design-system.
 *
 * Panel lateral deslizante desde la derecha (configurable). Patron
 * familiar legacy para side-panels (planner, admin).
 */

'use client';

import { useCallback, useEffect, type ReactNode, type CSSProperties } from 'react';
import { colors, radius, shadow, spacing, typography } from './tokens';

export type DrawerSide = 'right' | 'left';

export interface DrawerProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly side?: DrawerSide;
  readonly width?: number | string;
  readonly title?: ReactNode;
  readonly children?: ReactNode;
  readonly footer?: ReactNode;
  readonly 'data-testid'?: string;
}

export function Drawer({
  isOpen,
  onClose,
  side = 'right',
  width = 420,
  title,
  children,
  footer,
  'data-testid': testId,
}: DrawerProps) {
  const handleKey = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    },
    [onClose],
  );

  useEffect(() => {
    if (!isOpen) return;
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [isOpen, handleKey]);

  if (!isOpen) return null;

  const overlayStyle: CSSProperties = {
    position: 'fixed',
    inset: 0,
    background: colors.overlay,
    zIndex: 1000,
    display: 'flex',
    justifyContent: side === 'right' ? 'flex-end' : 'flex-start',
  };

  const panelStyle: CSSProperties = {
    background: colors.card,
    width,
    maxWidth: '100%',
    height: '100%',
    boxShadow: shadow.lg,
    display: 'flex',
    flexDirection: 'column',
    fontFamily: typography.fontFamily,
    borderTopLeftRadius: side === 'right' ? radius.lg : 0,
    borderBottomLeftRadius: side === 'right' ? radius.lg : 0,
    borderTopRightRadius: side === 'left' ? radius.lg : 0,
    borderBottomRightRadius: side === 'left' ? radius.lg : 0,
    animation: `svDrawerSlide 300ms cubic-bezier(0.32, 0.72, 0, 1)`,
  };

  return (
    <div
      role="presentation"
      data-testid={testId}
      style={overlayStyle}
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <style>{`
        @keyframes svDrawerSlide { from { transform: translateX(${side === 'right' ? '100%' : '-100%'}); } to { transform: translateX(0); } }
      `}</style>
      <aside role="dialog" aria-modal="true" style={panelStyle}>
        {title ? (
          <div
            style={{
              padding: `${spacing.xl} ${spacing['3xl']}`,
              borderBottom: `1px solid ${colors.border}`,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <h2
              style={{
                margin: 0,
                fontSize: typography.sizes.lg,
                fontWeight: typography.weights.bold,
                letterSpacing: typography.letterSpacing.tight,
              }}
            >
              {title}
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar"
              data-testid="drawer-close"
              style={{
                background: 'transparent',
                border: 0,
                color: colors.textSecondary,
                fontSize: 24,
                cursor: 'pointer',
                lineHeight: 1,
              }}
            >
              ×
            </button>
          </div>
        ) : null}
        <div style={{ flex: 1, overflow: 'auto', padding: spacing['3xl'] }}>{children}</div>
        {footer ? (
          <div
            style={{
              padding: `${spacing.xl} ${spacing['3xl']}`,
              borderTop: `1px solid ${colors.border}`,
            }}
          >
            {footer}
          </div>
        ) : null}
      </aside>
    </div>
  );
}
