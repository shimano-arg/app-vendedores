import { z } from 'zod';

/**
 * Producto del catalogo Shimano.
 * - sku: identificador interno (ej. SKU-DEMO-001). Regex alineada con PedidoLineaSchema.
 * - marca: Shimano / sub-marcas (Pescar, Bike). null en fixtures sin asignar.
 * - familia/subfamilia: taxonomia comercial (Pesca/Bike/...).
 * - precioLista: ARS nonnegative, 2 decimales.
 * - activo: discontinuados quedan en catalogo con activo=false para historial.
 *
 * Nota: no incluimos datos sensibles (costo, margen) en el payload del catalogo
 * que se expone al web. Esos campos van en vistas internas (BI/admin).
 */
export const SKU_REGEX = /^[A-Z0-9-]{3,32}$/i;

export const MarcaEnum = z.enum(['SHIMANO', 'PESCA', 'BIKE', 'OTROS']);
export type Marca = z.infer<typeof MarcaEnum>;

export const ProductoSchema = z.object({
  sku: z.string().regex(SKU_REGEX),
  nombre: z.string().min(1).max(256),
  marca: MarcaEnum.nullable(),
  familia: z.string().max(64).nullable(),
  subfamilia: z.string().max(64).nullable(),
  precioLista: z.number().nonnegative(),
  moneda: z.enum(['ARS', 'USD']).default('ARS'),
  activo: z.boolean().default(true),
});
export type Producto = z.infer<typeof ProductoSchema>;

/**
 * Query params para GET /productos (listado + filtros).
 * Todos opcionales; sin filtros devuelve el catalogo paginado.
 */
export const ProductoQuerySchema = z.object({
  q: z.string().min(1).max(128).optional(), // search libre (nombre/sku)
  marca: MarcaEnum.optional(),
  familia: z.string().max(64).optional(),
  activo: z
    .union([z.literal('true'), z.literal('false'), z.boolean()])
    .optional()
    .transform((v) => {
      if (v === undefined) return undefined;
      if (typeof v === 'boolean') return v;
      return v === 'true';
    }),
  limit: z.coerce.number().int().positive().max(200).default(50),
  offset: z.coerce.number().int().nonnegative().default(0),
});
export type ProductoQuery = z.infer<typeof ProductoQuerySchema>;

/**
 * Respuesta paginada estandar.
 */
export const ProductoListResponseSchema = z.object({
  data: z.array(ProductoSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
export type ProductoListResponse = z.infer<typeof ProductoListResponseSchema>;
