import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  ProductoQuerySchema,
  SKU_REGEX,
  type ProductoListResponse,
} from '@shimano/shared';
import { requireAuth, requireRole, type AuthVariables } from '../middleware/auth.js';
import { createCatalogRepository } from '../repositories/catalog.repository.js';

/**
 * Modulo Catalogo (R10 Section 9, migracion progresiva: primer modulo).
 *
 * Alias: /catalog (nombre canonico pedido en el ticket) sobre el mismo
 * repositorio. Dejamos /productos activo con la misma logica para no
 * romper tests existentes.
 *
 * Roles permitidos: cualquier rol autenticado puede listar catalogo
 * (es dato comercial, no PII ni dato financiero). Pero SI exigimos auth
 * (R10 Section 9: NO exposicion externa sin auth).
 */

export const catalogRoute = new Hono<{ Variables: AuthVariables }>();

const repo = createCatalogRepository(); // fixtures mode (sin db)

catalogRoute.use('/catalog/*', requireAuth);
catalogRoute.use('/catalog/*', requireRole(['admin', 'vendedor', 'reader', 'vde']));

catalogRoute.get(
  '/catalog',
  zValidator('query', ProductoQuerySchema),
  async (c) => {
    const query = c.req.valid('query');
    const result = await repo.listProductos(query);
    const response: ProductoListResponse = {
      data: [...result.data],
      total: result.total,
      limit: query.limit,
      offset: query.offset,
    };
    return c.json(response);
  },
);

catalogRoute.get(
  '/catalog/:sku',
  zValidator('param', z.object({ sku: z.string().regex(SKU_REGEX) })),
  async (c) => {
    const { sku } = c.req.valid('param');
    const producto = await repo.getBySku(sku);
    if (!producto) {
      return c.json({ error: 'producto_not_found', sku }, 404);
    }
    return c.json(producto);
  },
);
