/**
 * R24 P5.B — <Modal> Shimano design-system.
 *
 * Portal-like overlay client-side con cierre por ESC + click afuera.
 * `isOpen` controla visibility; se pasa `onClose` para sincronizar.
 *
 * Replica el look "modal Apple v653" del legacy (blur overlay, pill
 * close, border-radius 16, sombra lg).
 */

'use client';

import {
  useCallback,
  useEffect,
  useRef,
  type ReactNode,
  type CSSProperties,
} from 'react';
import { colors, radius, shadow, spacing, typography, transition } from './tokens';

export interface ModalProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly title?: ReactNode;
  readonly subtitle?: ReactNode;
  readonly footer?: ReactNode;
  readonly children?: ReactNode;
  readonly width?: number | string;
  readonly closeOnBackdrop?: boolean;
  readonly 'data-testid'?: string;
}

export function Modal({
  isOpen,
  onClose,
  title,
  subtitle,
  footer,
  children,
  width = 640,
  closeOnBackdrop = true,
  'data-testid': testId,
}: ModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const handleKey = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    },
    [onClose],
  );

  useEffect(() => {
    if (!isOpen) return;
    document.addEventListener('keydown', handleKey);
    dialogRef.current?.focus();
    return () => document.removeEventListener('keydown', handleKey);
  }, [isOpen, handleKey]);

  if (!isOpen) return null;

  const overlayStyle: CSSProperties = {
    position: 'fixed',
    inset: 0,
    background: colors.overlay,
    backdropFilter: 'blur(20px) saturate(180%)',
    WebkitBackdropFilter: 'blur(20px) saturate(180%)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1000,
    padding: spacing.xl,
    animation: `svModalFadeIn 300ms cubic-bezier(0.32, 0.72, 0, 1)`,
  };

  const dialogStyle: CSSProperties = {
    background: colors.card,
    borderRadius: radius.xl,
    boxShadow: shadow.lg,
    fontFamily: typography.fontFamily,
    color: colors.text,
    maxWidth: '100%',
    width,
    maxHeight: '90vh',
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    outline: 'none',
    animation: `svModalSlideIn 400ms cubic-bezier(0.32, 0.72, 0, 1)`,
  };

  const headerStyle: CSSProperties = {
    padding: `${spacing['2xl']} ${spacing['4xl']}`,
    borderBottom: `1px solid ${colors.border}`,
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.lg,
  };

  const bodyStyle: CSSProperties = {
    padding: spacing['4xl'],
    overflowY: 'auto',
    flex: 1,
    background: colors.bgSecondary,
  };

  const footerStyle: CSSProperties = {
    padding: `${spacing.xl} ${spacing['4xl']}`,
    borderTop: `1px solid ${colors.border}`,
    display: 'flex',
    justifyContent: 'flex-end',
    gap: spacing.lg,
  };

  return (
    <div
      style={overlayStyle}
      role="presentation"
      data-testid={testId}
      onClick={(ev) => {
        if (!closeOnBackdrop) return;
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <style>{`
        @keyframes svModalFadeIn { from { opacity: 0; } to { opacity: 1; } }
        @keyframes svModalSlideIn {
          from { transform: translateY(30px) scale(0.94); opacity: 0; }
          to { transform: translateY(0) scale(1); opacity: 1; }
        }
      `}</style>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? 'sv-modal-title' : undefined}
        tabIndex={-1}
        style={dialogStyle}
      >
        {title || subtitle ? (
          <div style={headerStyle}>
            <div>
              {title ? (
                <h2
                  id="sv-modal-title"
                  style={{
                    margin: 0,
                    fontSize: typography.sizes.lg,
                    fontWeight: typography.weights.bold,
                    letterSpacing: typography.letterSpacing.tight,
                  }}
                >
                  {title}
                </h2>
              ) : null}
              {subtitle ? (
                <div style={{ fontSize: 13, color: colors.textSecondary, marginTop: 4 }}>
                  {subtitle}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar"
              data-testid="modal-close"
              style={{
                background: 'transparent',
                border: 0,
                color: colors.textSecondary,
                fontSize: 26,
                cursor: 'pointer',
                lineHeight: 1,
                padding: 0,
                transition: `color ${transition.fast}`,
              }}
            >
              ×
            </button>
          </div>
        ) : null}
        <div style={bodyStyle}>{children}</div>
        {footer ? <div style={footerStyle}>{footer}</div> : null}
      </div>
    </div>
  );
}
