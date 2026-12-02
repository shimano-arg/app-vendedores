import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  requireAuth,
  requireRole,
  type AuthVariables,
} from '../middleware/auth.js';
import {
  NotificationCreateInputSchema,
  NotificationListQuerySchema,
} from '@shimano/shared';
import { createNotificationsRepository } from '../repositories/notifications.repository.js';
import { getDb } from '../db.js';

/**
 * R15 §9 Bloque C — Modulo 7 Notificaciones.
 *
 * Endpoints:
 *   GET  /notifications           (list + filtros, target lee las propias;
 *                                  admin/reader leen todas)
 *   POST /notifications/send      (INTERNAL: encola. fromUid se fuerza al
 *                                  auth real. No envia nada; worker job
 *                                  fuera de scope R15 Bloque C.)
 *
 * Reglas:
 *   - requireAuth obligatorio.
 *   - POST /notifications/send: admin solo. En legacy el equivalente es
 *     el CF notificaciones (Admin SDK bypassa rules). Aqui modelamos
 *     "internal" como admin-only.
 *   - GET /notifications: cualquier rol autenticado. Si no es admin/reader,
 *     se filtra forzosamente por targetUid === auth.userId (patron target).
 */

/**
 * R24 P9 — repo con lazy db binding.
 *
 * El repositorio puede ser:
 *   - fixture-only (sin db): mantiene el array `mutable` interno.
 *   - PG-backed (con db): escribe en la tabla `notifications`.
 *
 * Mantenemos el repo como singleton module-level para preservar el estado
 * mutable fixture (tests que encolan + listan en la misma request). Cuando
 * USE_PG=true, el primer getDb() puebla la referencia db y todas las
 * llamadas posteriores van a PG.
 *
 * Nota: para forzar re-init despues de setDbForTesting, usar _resetForTests().
 */
let repoCache: ReturnType<typeof createNotificationsRepository> | null = null;
function repo(): ReturnType<typeof createNotificationsRepository> {
  if (!repoCache) {
    repoCache = createNotificationsRepository({ db: getDb() });
  }
  return repoCache;
}
export function _resetNotificationsRepoForTests(): void {
  repoCache = null;
}

export const notificationsRoute = new Hono<{ Variables: AuthVariables }>();

notificationsRoute.use('/notifications/*', requireAuth);

// Casos cubiertos de /notifications sin wildcard: /notifications (sin /*)
// Pero Hono hace match exacto cuando no hay glob. El requireAuth sobre
// '/notifications/*' cubre '/notifications/send'. Añadimos tambien '/notifications'
// explicito.
notificationsRoute.use('/notifications', requireAuth);

notificationsRoute.get(
  '/notifications',
  requireRole(['admin', 'vendedor', 'vde', 'reader']),
  zValidator('query', NotificationListQuerySchema),
  async (c) => {
    const query = c.req.valid('query');
    const auth = c.get('auth');

    // Patron target: vendor/vde solo pueden ver las que les apuntan.
    // Admin/reader ven todas.
    if (auth.role === 'vendedor' || auth.role === 'vde') {
      if (query.targetUid !== undefined && query.targetUid !== auth.userId) {
        return c.json({ error: 'forbidden', code: 'target_scope_mismatch' }, 403);
      }
      const result = await repo().listNotifications({ ...query, targetUid: auth.userId });
      return c.json({
        data: result.data,
        total: result.total,
        limit: query.limit,
        offset: query.offset,
      });
    }

    const result = await repo().listNotifications(query);
    return c.json({
      data: result.data,
      total: result.total,
      limit: query.limit,
      offset: query.offset,
    });
  },
);

notificationsRoute.get(
  '/notifications/:id',
  requireRole(['admin', 'vendedor', 'vde', 'reader']),
  zValidator('param', z.object({ id: z.string().min(1).max(64) })),
  async (c) => {
    const { id } = c.req.valid('param');
    const auth = c.get('auth');
    const notif = await repo().getById(id);
    if (!notif) {
      return c.json({ error: 'notification_not_found', id }, 404);
    }
    // vendor/vde solo pueden ver las propias (target).
    if ((auth.role === 'vendedor' || auth.role === 'vde') && notif.targetUid !== auth.userId) {
      return c.json({ error: 'forbidden', code: 'target_scope_mismatch' }, 403);
    }
    return c.json(notif);
  },
);

/**
 * POST /notifications/send — ENCOLA una notificacion (state=queued).
 * NO envia nada real. Admin-only (equivalente a Admin SDK bypassando
 * rules en el legacy CF).
 *
 * Idempotency: (targetUid, idempotencyKey) unique:
 *   - 200 + created=false: ya existia.
 *   - 201 + created=true : nuevo registro.
 */
notificationsRoute.post(
  '/notifications/send',
  requireRole(['admin']),
  zValidator('json', NotificationCreateInputSchema),
  async (c) => {
    const input = c.req.valid('json');
    const auth = c.get('auth');
    // Seguridad: fromUid se fuerza al auth real.
    const normalized = {
      ...input,
      fromUid: auth.userId,
    };
    const { created, notification } = await repo().sendNotification(normalized);
    return c.json({ created, notification }, created ? 201 : 200);
  },
);

/**
 * R20 Frente C §11 — POST /notifications/:id/read.
 *
 * Marca una notificacion como leida por el target. Solo el target
 * puede marcarla (API-layer auth). Idempotente.
 *
 * Returns:
 *   - 200: marcado (o ya estaba marcado).
 *   - 404: notificacion no existe o no es tuya.
 */
notificationsRoute.post(
  '/notifications/:id/read',
  requireRole(['admin', 'vendedor', 'vde', 'reader']),
  zValidator('param', z.object({ id: z.string().min(1).max(64) })),
  async (c) => {
    const { id } = c.req.valid('param');
    const auth = c.get('auth');
    // Admin/reader pueden marcar cualquiera; vendor/vde solo las propias.
    let targetUid = auth.userId;
    if (auth.role === 'admin' || auth.role === 'reader') {
      // Admin/reader pueden pasar ?targetUid=X en query, o pasar la de la notif.
      const notif = await repo().getById(id);
      if (!notif) return c.json({ error: 'notification_not_found', id }, 404);
      targetUid = notif.targetUid;
    }
    const updated = await repo().markAsRead(id, targetUid);
    if (!updated) return c.json({ error: 'notification_not_found', id }, 404);
    return c.json(updated, 200);
  },
);
