import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { FIXTURE_CLIENTES, type Cliente } from '@shimano/shared';

export const clientesRoute = new Hono();

/**
 * Clientes:
 * - GET /clientes                 -> listado paginado + filtro por vendedorId / search.
 * - GET /clientes/:id             -> detalle.
 *
 * En produccion: tabla clientes (schema 001_init.sql) con index trgm en razon_social.
 * Aqui: fixtures sinteticos filtrados en memoria.
 */

const ClientesQuery = z.object({
  q: z.string().min(1).max(128).optional(),
  vendedorId: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().positive().max(200).default(50),
  offset: z.coerce.number().int().nonnegative().default(0),
});

function matchCliente(c: Cliente, q: z.infer<typeof ClientesQuery>): boolean {
  if (q.vendedorId !== undefined && c.vendedorId !== q.vendedorId) return false;
  if (q.q !== undefined) {
    const needle = q.q.toLowerCase();
    const hay = `${c.id} ${c.razonSocial} ${c.cardCode ?? ''}`.toLowerCase();
    if (!hay.includes(needle)) return false;
  }
  return true;
}

clientesRoute.get(
  '/clientes',
  zValidator('query', ClientesQuery),
  (c) => {
    const query = c.req.valid('query');
    const filtered = FIXTURE_CLIENTES.filter((cli) => matchCliente(cli, query));
    const page = filtered.slice(query.offset, query.offset + query.limit);
    return c.json({
      data: page,
      total: filtered.length,
      limit: query.limit,
      offset: query.offset,
    });
  },
);

clientesRoute.get(
  '/clientes/:id',
  zValidator(
    'param',
    z.object({ id: z.string().min(1).max(64) }),
  ),
  (c) => {
    const { id } = c.req.valid('param');
    const cliente = FIXTURE_CLIENTES.find((cli) => cli.id === id);
    if (!cliente) {
      return c.json({ error: 'cliente_not_found', id }, 404);
    }
    return c.json(cliente);
  },
);
