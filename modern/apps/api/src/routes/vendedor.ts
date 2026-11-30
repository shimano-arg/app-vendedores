import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { FIXTURE_VENDEDORES, type Vendedor } from '@shimano/shared';

export const vendedorRoute = new Hono();

/**
 * Vendedores:
 * - GET /vendedor           -> listado completo + filtro activo/zona.
 * - GET /vendedor/:id       -> detalle.
 *
 * En produccion: tabla vendedores (schema 001_init.sql).
 * Aqui: fixtures sinteticos. Nombres neutros, sin PII real.
 */

const VendedorQuery = z.object({
  activo: z
    .union([z.literal('true'), z.literal('false')])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  zona: z.string().min(1).max(64).optional(),
});

function matchVendedor(v: Vendedor, q: z.infer<typeof VendedorQuery>): boolean {
  if (q.activo !== undefined && v.activo !== q.activo) return false;
  if (q.zona !== undefined && v.zona !== q.zona) return false;
  return true;
}

vendedorRoute.get(
  '/vendedor',
  zValidator('query', VendedorQuery),
  (c) => {
    const query = c.req.valid('query');
    const filtered = FIXTURE_VENDEDORES.filter((v) => matchVendedor(v, query));
    return c.json({ data: filtered, total: filtered.length });
  },
);

vendedorRoute.get(
  '/vendedor/:id',
  zValidator('param', z.object({ id: z.string().min(1).max(64) })),
  (c) => {
    const { id } = c.req.valid('param');
    const vendedor = FIXTURE_VENDEDORES.find((v) => v.id === id);
    if (!vendedor) {
      return c.json({ error: 'vendedor_not_found', id }, 404);
    }
    return c.json(vendedor);
  },
);
