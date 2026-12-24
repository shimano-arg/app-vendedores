import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { Vendedor } from '@shimano/shared';
import { createVendedoresRepository } from '../repositories/vendedores.repository.js';
import { getDb } from '../db.js';

export const vendedorRoute = new Hono();

/**
 * Vendedores:
 * - GET /vendedor           -> listado completo + filtro activo/zona.
 * - GET /vendedor/:id       -> detalle.
 *
 * R24 P7 — ahora delega al repositorio `vendedores.repository` (modo dual):
 *   - con USE_PG=true -> Kysely contra tabla `vendedores`.
 *   - sin USE_PG -> fixtures en memoria.
 *
 * Los filtros `activo` y `zona` se aplican en memoria tras el listado del repo
 * (listAll ya trae todos los vendedores ordenados por nombre). Mantener la
 * logica aqui preserva el contrato publico sin forzar al repo a conocer
 * cada query knob del route layer.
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
  async (c) => {
    const query = c.req.valid('query');
    const repo = createVendedoresRepository({ db: getDb() });
    const all = await repo.listAll();
    const filtered = all.filter((v) => matchVendedor(v, query));
    return c.json({ data: filtered, total: filtered.length });
  },
);

vendedorRoute.get(
  '/vendedor/:id',
  zValidator('param', z.object({ id: z.string().min(1).max(64) })),
  async (c) => {
    const { id } = c.req.valid('param');
    const repo = createVendedoresRepository({ db: getDb() });
    const vendedor = await repo.getById(id);
    if (!vendedor) {
      return c.json({ error: 'vendedor_not_found', id }, 404);
    }
    return c.json(vendedor);
  },
);
