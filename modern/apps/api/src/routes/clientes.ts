import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { createClientesRepository } from '../repositories/clientes.repository.js';
import { getDb } from '../db.js';

export const clientesRoute = new Hono();

/**
 * Clientes:
 * - GET /clientes                 -> listado paginado + filtro por vendedorId / search.
 * - GET /clientes/:id             -> detalle.
 *
 * R24 P7 — ahora delega al repositorio `clientes.repository` (modo dual):
 *   - con USE_PG=true -> Kysely contra tabla `clientes` (ILIKE sobre
 *     razon_social/id/card_code, filtro vendedor_id, paginacion LIMIT/OFFSET).
 *   - sin USE_PG -> fixtures en memoria (misma logica que antes).
 *
 * El contrato publico del endpoint no cambia: `{ data, total, limit, offset }`.
 */

const ClientesQuery = z.object({
  q: z.string().min(1).max(128).optional(),
  vendedorId: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().positive().max(200).default(50),
  offset: z.coerce.number().int().nonnegative().default(0),
});

clientesRoute.get(
  '/clientes',
  zValidator('query', ClientesQuery),
  async (c) => {
    const query = c.req.valid('query');
    const repo = createClientesRepository({ db: getDb() });
    const { data, total } = await repo.listClientes(query);
    return c.json({
      data,
      total,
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
  async (c) => {
    const { id } = c.req.valid('param');
    const repo = createClientesRepository({ db: getDb() });
    const cliente = await repo.getById(id);
    if (!cliente) {
      return c.json({ error: 'cliente_not_found', id }, 404);
    }
    return c.json(cliente);
  },
);
