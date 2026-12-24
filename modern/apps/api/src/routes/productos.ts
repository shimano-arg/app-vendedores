import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  ProductoQuerySchema,
  SKU_REGEX,
  type ProductoListResponse,
} from '@shimano/shared';
import { createProductosRepository } from '../repositories/productos.repository.js';
import { getDb } from '../db.js';

export const productosRoute = new Hono();

/**
 * Catalogo + consulta unificada.
 * - GET /productos        -> listado paginado con filtros (marca/familia/activo/q).
 * - GET /productos/:sku   -> detalle de un producto.
 *
 * R24 P7 — ahora delega al repositorio `productos.repository` (modo dual):
 *   - con USE_PG=true -> Kysely contra tabla `productos` (filtros marca/familia/
 *     activo + ILIKE sobre sku/nombre + LIMIT/OFFSET).
 *   - sin USE_PG -> fixtures en memoria (comportamiento previo).
 *
 * El shape del response se mantiene: `{ data, total, limit, offset }`.
 */

productosRoute.get(
  '/productos',
  zValidator('query', ProductoQuerySchema),
  async (c) => {
    const query = c.req.valid('query');
    const repo = createProductosRepository({ db: getDb() });
    const { data, total } = await repo.listProductos(query);
    const response: ProductoListResponse = {
      data: [...data],
      total,
      limit: query.limit,
      offset: query.offset,
    };
    return c.json(response);
  },
);

productosRoute.get(
  '/productos/:sku',
  zValidator(
    'param',
    z.object({ sku: z.string().regex(SKU_REGEX) }),
  ),
  async (c) => {
    const { sku } = c.req.valid('param');
    const repo = createProductosRepository({ db: getDb() });
    const producto = await repo.getBySku(sku);
    if (!producto) {
      return c.json({ error: 'producto_not_found', sku }, 404);
    }
    return c.json(producto);
  },
);
