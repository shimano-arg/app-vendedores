import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  FIXTURE_PRODUCTOS,
  ProductoQuerySchema,
  SKU_REGEX,
  type Producto,
  type ProductoListResponse,
} from '@shimano/shared';

export const productosRoute = new Hono();

/**
 * Catalogo + consulta unificada.
 * - GET /productos        -> listado paginado con filtros (marca/familia/activo/q).
 * - GET /productos/:sku   -> detalle de un producto.
 *
 * En produccion: queries Kysely sobre tabla productos (ver 003_productos.sql).
 * Aqui: fixtures sinteticos filtrados en memoria.
 */

function matchProducto(p: Producto, q: ReturnType<typeof ProductoQuerySchema.parse>): boolean {
  if (q.marca !== undefined && p.marca !== q.marca) return false;
  if (q.familia !== undefined && p.familia !== q.familia) return false;
  if (q.activo !== undefined && p.activo !== q.activo) return false;
  if (q.q !== undefined) {
    const needle = q.q.toLowerCase();
    const haystack = `${p.sku} ${p.nombre}`.toLowerCase();
    if (!haystack.includes(needle)) return false;
  }
  return true;
}

productosRoute.get(
  '/productos',
  zValidator('query', ProductoQuerySchema),
  (c) => {
    const query = c.req.valid('query');
    const filtered = FIXTURE_PRODUCTOS.filter((p) => matchProducto(p, query));
    const page = filtered.slice(query.offset, query.offset + query.limit);
    const response: ProductoListResponse = {
      data: [...page],
      total: filtered.length,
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
  (c) => {
    const { sku } = c.req.valid('param');
    const producto = FIXTURE_PRODUCTOS.find((p) => p.sku.toUpperCase() === sku.toUpperCase());
    if (!producto) {
      return c.json({ error: 'producto_not_found', sku }, 404);
    }
    return c.json(producto);
  },
);
