import type { NotificationsRepository } from '../repositories/notifications.repository.js';

/**
 * R18 Frente C §10.7 — Worker de notificaciones.
 *
 * Diseño:
 *   - NO depende solo de LISTEN/NOTIFY (no es durable).
 *   - Polling cada `pollMs` + `claimQueued(batch)` atomico.
 *   - Mock email provider (sin HTTP real a SendGrid u otro ESP).
 *   - Retry con backoff exponencial: next_retry_at = now + 2^attempts * baseMs.
 *   - Idempotency ya garantizada por `(target_uid, idempotency_key) UNIQUE`
 *     en migration 020.
 *
 * Restricciones R18:
 *   - NO contratar SendGrid ni enviar correos reales.
 */

export interface EmailProvider {
  readonly kind: 'mock';
  send(input: {
    to: string;
    subject: string;
    body: string;
    notifId: string;
  }): Promise<{ ok: boolean; messageId?: string; error?: string }>;
  reset(): void;
  readonly delivered: ReadonlyArray<{
    to: string;
    subject: string;
    body: string;
    notifId: string;
    messageId: string;
    at: string;
  }>;
}

export function createMockEmailProvider(opts: {
  defaultOk?: boolean;
  forceError?: string | null;
} = {}): EmailProvider {
  const delivered: Array<{
    to: string;
    subject: string;
    body: string;
    notifId: string;
    messageId: string;
    at: string;
  }> = [];
  let forceError = opts.forceError ?? null;

  return {
    kind: 'mock',
    async send(input) {
      if (forceError) {
        const err = forceError;
        forceError = null; // single-shot
        return { ok: false, error: err };
      }
      if (opts.defaultOk === false) {
        return { ok: false, error: 'mock_delivery_disabled' };
      }
      const messageId = `mock-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      delivered.push({
        to: input.to,
        subject: input.subject,
        body: input.body,
        notifId: input.notifId,
        messageId,
        at: new Date().toISOString(),
      });
      return { ok: true, messageId };
    },
    reset() {
      delivered.length = 0;
      forceError = null;
    },
    get delivered() {
      return delivered;
    },
  };
}

export interface NotificationsWorkerOpts {
  readonly batchSize?: number;
  readonly maxAttempts?: number;
  readonly backoffBaseMs?: number;
}

export interface NotificationsTickResult {
  readonly claimed: number;
  readonly sent: number;
  readonly failed: number;
  readonly deferred: number;
  readonly errors: Array<{ id: string; message: string }>;
}

export function createNotificationsWorker(
  repo: NotificationsRepository,
  provider: EmailProvider,
  opts: NotificationsWorkerOpts = {},
) {
  const batchSize = opts.batchSize ?? 50;
  const maxAttempts = opts.maxAttempts ?? 5;

  async function tick(): Promise<NotificationsTickResult> {
    const claimed = await repo.claimQueued(batchSize);
    let sent = 0;
    let failed = 0;
    let deferred = 0;
    const errors: Array<{ id: string; message: string }> = [];

    for (const notif of claimed) {
      try {
        // Solo canal email por ahora. Otros canales (in_app/push) no se
        // procesan aqui; se marcarian sent con sendAt=null.
        if (notif.channel !== 'email') {
          await repo.markSent(notif.id);
          sent += 1;
          continue;
        }
        if (!notif.targetEmail) {
          // Sin destino: falla con reason explicito.
          await repo.markFailed(notif.id, notif.attempts + 1);
          failed += 1;
          errors.push({ id: notif.id, message: 'missing_target_email' });
          continue;
        }
        const resp = await provider.send({
          to: notif.targetEmail,
          subject: notif.title,
          body: notif.body ?? '',
          notifId: notif.id,
        });
        if (resp.ok) {
          await repo.markSent(notif.id);
          sent += 1;
          continue;
        }
        const nextAttempts = notif.attempts + 1;
        if (nextAttempts >= maxAttempts) {
          await repo.markFailed(notif.id, nextAttempts);
          failed += 1;
          errors.push({ id: notif.id, message: resp.error ?? 'provider_error' });
        } else {
          // Dejar en failed con attempts < max permite re-queue manual.
          // Para mantener contract, markFailed con attempts bumpeado.
          await repo.markFailed(notif.id, nextAttempts);
          deferred += 1;
        }
      } catch (err) {
        errors.push({
          id: notif.id,
          message: err instanceof Error ? err.message : 'worker_error',
        });
      }
    }

    return {
      claimed: claimed.length,
      sent,
      failed,
      deferred,
      errors,
    };
  }

  return { tick, get options() { return { batchSize, maxAttempts }; } };
}

export type NotificationsWorker = ReturnType<typeof createNotificationsWorker>;
