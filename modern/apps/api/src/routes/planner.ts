import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { PlannerQuerySchema } from '@shimano/shared';
import { requireAuth, type AuthVariables } from '../middleware/auth.js';
import { createPlannerRepository } from '../repositories/planner.repository.js';
import { createPlannerPositionsRepository } from '../repositories/planner-positions.repository.js';
import { _repos as _txRepos } from './transaccional.js';

/**
 * R15 Bloque C §9 — Planner routes.
 * R19 Frente B §8.f — drag-drop endpoints (PUT /planner/positions).
 *
 * Endpoints:
 *   GET /planner                → board agrupado por columna (Kanban).
 *   GET /planner/list           → listado plano de cards.
 *   GET /planner/positions      → overrides del usuario.
 *   PUT /planner/positions      → upsert posicion {pedidoId, column, index}.
 *   DELETE /planner/positions/:pedidoId → quitar override (volver al derivado).
 *
 * Todos requieren auth. Non-admin solo ve sus propios pedidos (vendorKey).
 * Las positions son por-usuario — Pablo no toca las de Maria.
 */

const plannerRepo = createPlannerRepository({ pedidosTxRepo: _txRepos.pedidosTxRepo });
const plannerPositionsRepo = createPlannerPositionsRepository({});

export const _plannerRepo = plannerRepo;
export const _plannerPositionsRepo = plannerPositionsRepo;

export const plannerRoute = new Hono<{ Variables: AuthVariables }>();

plannerRoute.use('/planner/*', requireAuth);
plannerRoute.use('/planner', requireAuth);

plannerRoute.get('/planner', zValidator('query', PlannerQuerySchema), async (c) => {
  const query = c.req.valid('query');
  const auth = c.get('auth');
  const board = await plannerRepo.board({
    query,
    byVendorKey: auth.vendorKey,
    isAdmin: auth.role === 'admin',
  });
  return c.json(board);
});

plannerRoute.get('/planner/list', zValidator('query', PlannerQuerySchema), async (c) => {
  const query = c.req.valid('query');
  const auth = c.get('auth');
  const cards = await plannerRepo.listCards({
    query,
    byVendorKey: auth.vendorKey,
    isAdmin: auth.role === 'admin',
  });
  return c.json({ data: cards, total: cards.length });
});

// R19 Frente B — drag-drop overlay endpoints.

const PlannerColumnEnum = z.enum([
  'oferta',
  'pending',
  'confirmado',
  'asig',
  'facturar',
  'entregado',
]);

const UpsertPositionSchema = z.object({
  pedidoId: z.string().min(1).max(64),
  columnOverride: PlannerColumnEnum.nullable(),
  positionIndex: z.number().finite(),
});

plannerRoute.get('/planner/positions', async (c) => {
  const auth = c.get('auth');
  const positions = await plannerPositionsRepo.listByUser(auth.userId);
  return c.json({ data: positions, total: positions.length });
});

plannerRoute.put(
  '/planner/positions',
  zValidator('json', UpsertPositionSchema),
  async (c) => {
    const body = c.req.valid('json');
    const auth = c.get('auth');
    const rec = await plannerPositionsRepo.upsert({
      userUid: auth.userId,
      pedidoId: body.pedidoId,
      columnOverride: body.columnOverride,
      positionIndex: body.positionIndex,
      updatedByUid: auth.userId,
    });
    return c.json(rec);
  },
);

plannerRoute.delete('/planner/positions/:pedidoId', async (c) => {
  const pedidoId = c.req.param('pedidoId');
  if (!pedidoId) return c.json({ error: 'pedidoId_required' }, 400);
  const auth = c.get('auth');
  const removed = await plannerPositionsRepo.remove(auth.userId, pedidoId);
  return c.json({ removed });
});
