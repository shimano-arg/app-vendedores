import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { PlannerQuerySchema } from '@shimano/shared';
import { requireAuth, type AuthVariables } from '../middleware/auth.js';
import { createPlannerRepository } from '../repositories/planner.repository.js';
import { _repos as _txRepos } from './transaccional.js';

/**
 * R15 Bloque C §9 — Planner routes.
 *
 * Endpoints:
 *   GET /planner           → board agrupado por columna (Kanban).
 *   GET /planner/list      → listado plano de cards (para debug / export UI).
 *
 * Todos requieren auth. Non-admin solo ve sus propios pedidos (vendorKey).
 */

const plannerRepo = createPlannerRepository({ pedidosTxRepo: _txRepos.pedidosTxRepo });

export const _plannerRepo = plannerRepo;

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
