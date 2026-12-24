import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { requireAuth, requireRole, assertVendorScope, type AuthVariables } from '../middleware/auth.js';
import { createPedidosRepository } from '../repositories/pedidos.repository.js';

/**
 * Rutas sensibles por vendedor (bajo /vendedor/:id/...).
 *
 * Reglas (R10 Section 9):
 *  - Auth OBLIGATORIA.
 *  - Aislamiento por vendedor: solo accesible si auth.vendorKey === :id,
 *    excepto rol admin (global).
 *  - Guard doble: ademas del middleware, el repo filtra por vendedor_id.
 */

export const vendedorSecureRoute = new Hono<{ Variables: AuthVariables }>();

const pedidosRepo = createPedidosRepository();

vendedorSecureRoute.use('/vendedor/:id/*', requireAuth);
vendedorSecureRoute.use('/vendedor/:id/*', requireRole(['admin', 'vendedor', 'vde']));

vendedorSecureRoute.get(
  '/vendedor/:id/pedidos',
  zValidator('param', z.object({ id: z.string().min(1).max(64) })),
  async (c) => {
    const { id } = c.req.valid('param');
    const auth = c.get('auth');

    if (!assertVendorScope(auth, id)) {
      return c.json(
        {
          error: 'forbidden',
          code: 'vendor_scope_mismatch',
          // No devolvemos auth.vendorKey (fuga de info util para probing).
        },
        403,
      );
    }

    const pedidos = await pedidosRepo.getPedidosByVendedor(id);
    return c.json({ data: pedidos, total: pedidos.length });
  },
);

/**
 * Admin-only: listar pedidos globalmente.
 * Pre-chequeo: requireRole bloquea no-admins con 403.
 * Guard repo: getAllPedidos exige flag isAdmin; si alguien rompe el middleware,
 * el repo devuelve []. Defense in depth.
 */
vendedorSecureRoute.use('/admin/*', requireAuth);
vendedorSecureRoute.use('/admin/*', requireRole(['admin']));

vendedorSecureRoute.get('/admin/pedidos', async (c) => {
  const auth = c.get('auth');
  const pedidos = await pedidosRepo.getAllPedidos({ isAdmin: auth.role === 'admin' });
  return c.json({ data: pedidos, total: pedidos.length });
});
