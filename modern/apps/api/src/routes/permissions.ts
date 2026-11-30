import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { PermissionQuerySchema, UserRoleEnum } from '@shimano/shared';
import { requireAuth, type AuthVariables } from '../middleware/auth.js';
import { createPermissionsRepository } from '../repositories/permissions.repository.js';

export const permissionsRoute = new Hono<{ Variables: AuthVariables }>();

/**
 * Permisos (R14 §10 Bloque A).
 *
 * - GET /permisos            -> cualquier rol autenticado (lo usan los
 *                               clients para renderizar nav). Esto es
 *                               seguro porque devuelve el catalogo
 *                               (quien-puede-que), no datos sensibles.
 * - GET /permisos/for-role   -> helper que devuelve recursos visibles
 *                               para el rol del caller (o un rol
 *                               pasado como query, admin-only).
 *
 * El catalogo NO se edita por API en este bloque (seed via migracion).
 */

permissionsRoute.use('/permisos', requireAuth);
permissionsRoute.use('/permisos/*', requireAuth);

permissionsRoute.get(
  '/permisos',
  zValidator('query', PermissionQuerySchema),
  async (c) => {
    const query = c.req.valid('query');
    const repo = createPermissionsRepository({});
    const result = await repo.listPermissions(query);
    return c.json({
      data: result.data,
      total: result.total,
      limit: query.limit,
      offset: query.offset,
    });
  },
);

/**
 * GET /permisos/for-role
 *
 * - Sin ?role=: devuelve los recursos visibles para el rol del caller.
 *   Ideal para el front al bootstrapear la nav. No requiere admin.
 *
 * - Con ?role=X: devuelve los recursos visibles para X. Solo admin
 *   (no queremos exponer el grid completo a vendedor/VDE).
 */
permissionsRoute.get('/permisos/for-role', async (c) => {
  const auth = c.get('auth');
  const askedRoleRaw = c.req.query('role');
  let targetRole = auth.role;
  if (askedRoleRaw !== undefined) {
    const parsed = UserRoleEnum.safeParse(askedRoleRaw);
    if (!parsed.success) {
      return c.json({ error: 'invalid_role', role: askedRoleRaw }, 400);
    }
    // Solo admin puede consultar nav de otro rol.
    if (auth.role !== 'admin' && parsed.data !== auth.role) {
      return c.json({ error: 'forbidden', code: 'role_cross_query_requires_admin' }, 403);
    }
    targetRole = parsed.data;
  }
  const repo = createPermissionsRepository({});
  const resources = await repo.resourcesVisibleToRole(targetRole);
  return c.json({ role: targetRole, resources });
});
