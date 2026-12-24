import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  UserQuerySchema,
  UserCreateSchema,
  UserUpdateSchema,
} from '@shimano/shared';
import { requireAuth, requireRole, type AuthVariables } from '../middleware/auth.js';
import { createUsersRepository } from '../repositories/users.repository.js';

export const usersRoute = new Hono<{ Variables: AuthVariables }>();

/**
 * Usuarios (R14 §10 Bloque A).
 *
 * TODAS las rutas requieren auth + role=admin (ver firestore.rules
 * match /roles/{uid}: admin + gerente leen cross-role; vendedor/VDE
 * NO). Mapeamos legacy gerente -> admin para este scope.
 *
 * Respuestas: shape minimo. No se filtra credenciales porque el
 * modern no guarda password/totp (fuente: Firebase Auth / IdP).
 */

const UidParam = z.object({ uid: z.string().min(1).max(128) });

usersRoute.use('/usuarios', requireAuth, requireRole(['admin']));
usersRoute.use('/usuarios/*', requireAuth, requireRole(['admin']));

usersRoute.get('/usuarios', zValidator('query', UserQuerySchema), async (c) => {
  const query = c.req.valid('query');
  const repo = createUsersRepository({});
  const result = await repo.listUsers(query);
  return c.json({
    data: result.data,
    total: result.total,
    limit: query.limit,
    offset: query.offset,
  });
});

usersRoute.get(
  '/usuarios/:uid',
  zValidator('param', UidParam),
  async (c) => {
    const { uid } = c.req.valid('param');
    const repo = createUsersRepository({});
    const user = await repo.getByUid(uid);
    if (!user) return c.json({ error: 'user_not_found', uid }, 404);
    return c.json(user);
  },
);

usersRoute.post(
  '/usuarios',
  zValidator('json', UserCreateSchema),
  async (c) => {
    const payload = c.req.valid('json');
    const repo = createUsersRepository({});
    // Guard: si ya existe, 409 (no sobreescribimos via POST).
    const existing = await repo.getByUid(payload.uid);
    if (existing) {
      return c.json({ error: 'user_already_exists', uid: payload.uid }, 409);
    }
    const created = await repo.createUser(payload);
    return c.json(created, 201);
  },
);

usersRoute.put(
  '/usuarios/:uid',
  zValidator('param', UidParam),
  zValidator('json', UserUpdateSchema),
  async (c) => {
    const { uid } = c.req.valid('param');
    const patch = c.req.valid('json');
    const repo = createUsersRepository({});
    const updated = await repo.updateUser(uid, patch);
    if (!updated) return c.json({ error: 'user_not_found', uid }, 404);
    return c.json(updated);
  },
);

/**
 * DELETE es soft-delete (active=false). Mantenemos la fila para
 * historial de roles asignados a pedidos / visits.
 */
usersRoute.delete(
  '/usuarios/:uid',
  zValidator('param', UidParam),
  async (c) => {
    const { uid } = c.req.valid('param');
    const repo = createUsersRepository({});
    const deactivated = await repo.deactivateUser(uid);
    if (!deactivated) return c.json({ error: 'user_not_found', uid }, 404);
    return c.json({ ok: true, user: deactivated });
  },
);
