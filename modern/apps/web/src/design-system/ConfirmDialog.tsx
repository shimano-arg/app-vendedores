/**
 * R24 P5.B — <ConfirmDialog> Shimano design-system.
 *
 * Variante de Modal especializada en confirmaciones: titulo + mensaje
 * + boton confirmar/cancelar. `variant="destructive"` usa Button rojo.
 */

'use client';

import type { ReactNode } from 'react';
import { Modal } from './Modal';
import { Button } from './Button';

export interface ConfirmDialogProps {
  readonly isOpen: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void | Promise<void>;
  readonly title: ReactNode;
  readonly message?: ReactNode;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  readonly variant?: 'primary' | 'destructive';
  readonly isConfirming?: boolean;
  readonly 'data-testid'?: string;
}

export function ConfirmDialog({
  isOpen,
  onCancel,
  onConfirm,
  title,
  message,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  variant = 'primary',
  isConfirming = false,
  'data-testid': testId = 'confirm-dialog',
}: ConfirmDialogProps) {
  return (
    <Modal
      isOpen={isOpen}
      onClose={onCancel}
      title={title}
      width={420}
      data-testid={testId}
      footer={
        <>
          <Button
            variant="secondary"
            size="md"
            onClick={onCancel}
            disabled={isConfirming}
            data-testid={`${testId}-cancel`}
          >
            {cancelLabel}
          </Button>
          <Button
            variant={variant === 'destructive' ? 'destructive' : 'primary'}
            size="md"
            onClick={() => void onConfirm()}
            disabled={isConfirming}
            data-testid={`${testId}-confirm`}
          >
            {isConfirming ? 'Procesando...' : confirmLabel}
          </Button>
        </>
      }
    >
      {message}
    </Modal>
  );
}
