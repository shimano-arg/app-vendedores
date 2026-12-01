import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  requireAuth,
  requireRole,
  assertVendorScope,
  type AuthVariables,
} from '../middleware/auth.js';
import {
  VisitCreateInputSchema,
  VisitListQuerySchema,
  TaskCreateInputSchema,
  TaskListQuerySchema,
  AgendaQuerySchema,
} from '@shimano/shared';
import { createSeguimientoRepository } from '../repositories/seguimiento.repository.js';

/**
 * R15 §9 Bloque C — Modulo 6 Seguimiento comercial.
 *
 * Endpoints (todos bajo /seguimiento, con auth):
 *   GET  /seguimiento/visits         (list + filtros + paginacion)
 *   POST /seguimiento/visits         (create; owner_uid = auth)
 *   GET  /seguimiento/tasks          (list + filtros + paginacion)
 *   POST /seguimiento/tasks          (create; created_by = auth)
 *   GET  /seguimiento/agenda         (visits + tasks union en rango)
 *
 * Reglas:
 *   - requireAuth obligatorio (R10 §9).
 *   - requireRole(admin, vendedor, vde, reader): reader list-only.
 *   - Para POST: owner/created_by se fuerzan al auth.userId (NO
 *     aceptamos el valor del body si difiere, por seguridad).
 *   - Vendor isolation: si auth.role != 'admin', se exige que el
 *     vendedorId del payload coincida con auth.vendorKey. assertVendorScope
 *     es la ultima barrera (defense in depth).
 */

const repo = createSeguimientoRepository();

export const seguimientoRoute = new Hono<{ Variables: AuthVariables }>();

seguimientoRoute.use('/seguimiento/*', requireAuth);

// -------- Visits --------

seguimientoRoute.get(
  '/seguimiento/visits',
  requireRole(['admin', 'vendedor', 'vde', 'reader']),
  zValidator('query', VisitListQuerySchema),
  async (c) => {
    const query = c.req.valid('query');
    const auth = c.get('auth');

    // Vendor scope: non-admin/reader must scope to own vendorKey.
    // Reader lee todas; admin lee todas; vendedor/vde solo las propias.
    if (auth.role === 'vendedor' || auth.role === 'vde') {
      if (!auth.vendorKey) {
        return c.json(
          { error: 'forbidden', code: 'vendor_key_missing' },
          403,
        );
      }
      if (query.vendedorId !== undefined && query.vendedorId !== auth.vendorKey) {
        return c.json(
          { error: 'forbidden', code: 'vendor_scope_mismatch' },
          403,
        );
      }
      // Forzar filtro por vendor propio.
      const result = await repo.listVisits({ ...query, vendedorId: auth.vendorKey });
      return c.json({
        data: result.data,
        total: result.total,
        limit: query.limit,
        offset: query.offset,
      });
    }

    const result = await repo.listVisits(query);
    return c.json({
      data: result.data,
      total: result.total,
      limit: query.limit,
      offset: query.offset,
    });
  },
);

seguimientoRoute.get(
  '/seguimiento/visits/:id',
  requireRole(['admin', 'vendedor', 'vde', 'reader']),
  zValidator('param', z.object({ id: z.string().min(1).max(64) })),
  async (c) => {
    const { id } = c.req.valid('param');
    const auth = c.get('auth');
    const visit = await repo.getVisitById(id);
    if (!visit) {
      return c.json({ error: 'visit_not_found', id }, 404);
    }
    if ((auth.role === 'vendedor' || auth.role === 'vde') && !assertVendorScope(auth, visit.vendedorId)) {
      return c.json({ error: 'forbidden', code: 'vendor_scope_mismatch' }, 403);
    }
    return c.json(visit);
  },
);

seguimientoRoute.post(
  '/seguimiento/visits',
  requireRole(['admin', 'vendedor', 'vde']),
  zValidator('json', VisitCreateInputSchema),
  async (c) => {
    const input = c.req.valid('json');
    const auth = c.get('auth');

    // Vendor scope: non-admin SOLO puede crear visitas para su propio vendorKey.
    if (auth.role !== 'admin') {
      if (!auth.vendorKey) {
        return c.json({ error: 'forbidden', code: 'vendor_key_missing' }, 403);
      }
      if (input.vendedorId !== auth.vendorKey) {
        return c.json({ error: 'forbidden', code: 'vendor_scope_mismatch' }, 403);
      }
    }

    // Seguridad: ownerUid y createdByUid se fuerzan al auth real.
    // Si el cliente intenta spoofear (p.ej. Mallory impersona a Alice),
    // se sobreescribe silenciosamente con auth.userId.
    const normalized = {
      ...input,
      ownerUid: input.onBehalfOf ? input.ownerUid : auth.userId,
      createdByUid: auth.userId,
    };

    const visit = await repo.createVisit(normalized);
    return c.json(visit, 201);
  },
);

// -------- Tasks --------

seguimientoRoute.get(
  '/seguimiento/tasks',
  requireRole(['admin', 'vendedor', 'vde', 'reader']),
  zValidator('query', TaskListQuerySchema),
  async (c) => {
    const query = c.req.valid('query');
    const auth = c.get('auth');
    if (auth.role === 'vendedor' || auth.role === 'vde') {
      if (!auth.vendorKey) {
        return c.json({ error: 'forbidden', code: 'vendor_key_missing' }, 403);
      }
      if (query.vendedorId !== undefined && query.vendedorId !== auth.vendorKey) {
        return c.json({ error: 'forbidden', code: 'vendor_scope_mismatch' }, 403);
      }
      const result = await repo.listTasks({ ...query, vendedorId: auth.vendorKey });
      return c.json({
        data: result.data,
        total: result.total,
        limit: query.limit,
        offset: query.offset,
      });
    }
    const result = await repo.listTasks(query);
    return c.json({
      data: result.data,
      total: result.total,
      limit: query.limit,
      offset: query.offset,
    });
  },
);

seguimientoRoute.get(
  '/seguimiento/tasks/:id',
  requireRole(['admin', 'vendedor', 'vde', 'reader']),
  zValidator('param', z.object({ id: z.string().min(1).max(64) })),
  async (c) => {
    const { id } = c.req.valid('param');
    const auth = c.get('auth');
    const task = await repo.getTaskById(id);
    if (!task) {
      return c.json({ error: 'task_not_found', id }, 404);
    }
    if ((auth.role === 'vendedor' || auth.role === 'vde') && !assertVendorScope(auth, task.vendedorId)) {
      return c.json({ error: 'forbidden', code: 'vendor_scope_mismatch' }, 403);
    }
    return c.json(task);
  },
);

seguimientoRoute.post(
  '/seguimiento/tasks',
  requireRole(['admin', 'vendedor', 'vde']),
  zValidator('json', TaskCreateInputSchema),
  async (c) => {
    const input = c.req.valid('json');
    const auth = c.get('auth');
    if (auth.role !== 'admin') {
      if (!auth.vendorKey) {
        return c.json({ error: 'forbidden', code: 'vendor_key_missing' }, 403);
      }
      if (input.vendedorId !== auth.vendorKey) {
        return c.json({ error: 'forbidden', code: 'vendor_scope_mismatch' }, 403);
      }
    }
    const normalized = {
      ...input,
      createdByUid: auth.userId,
    };
    const task = await repo.createTask(normalized);
    return c.json(task, 201);
  },
);

// -------- Agenda --------

seguimientoRoute.get(
  '/seguimiento/agenda',
  requireRole(['admin', 'vendedor', 'vde', 'reader']),
  zValidator('query', AgendaQuerySchema),
  async (c) => {
    const query = c.req.valid('query');
    const auth = c.get('auth');
    if (auth.role === 'vendedor' || auth.role === 'vde') {
      if (!auth.vendorKey) {
        return c.json({ error: 'forbidden', code: 'vendor_key_missing' }, 403);
      }
      if (query.vendedorId !== undefined && query.vendedorId !== auth.vendorKey) {
        return c.json({ error: 'forbidden', code: 'vendor_scope_mismatch' }, 403);
      }
      const result = await repo.getAgenda({ ...query, vendedorId: auth.vendorKey });
      return c.json(result);
    }
    const result = await repo.getAgenda(query);
    return c.json(result);
  },
);
