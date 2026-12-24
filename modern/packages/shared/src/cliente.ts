import { z } from 'zod';

/**
 * Cliente: cuenta comercial. Equivalente al CardCode SAP.
 * cardCode sigue formato SAP (ej. "C00001"). Se mantiene opcional
 * porque hay clientes pre-SAP solo en el CRM.
 */
export const ClienteSchema = z.object({
  id: z.string().min(1).max(64),
  cardCode: z.string().regex(/^[A-Z0-9-]{1,32}$/).nullable(),
  razonSocial: z.string().min(1).max(256),
  cuit: z.string().regex(/^\d{11}$/).nullable(),
  provincia: z.string().max(64).nullable(),
  localidad: z.string().max(128).nullable(),
  vendedorId: z.string().min(1).max(64).nullable(),
});

export type Cliente = z.infer<typeof ClienteSchema>;

/**
 * Respuesta paginada de GET /clientes.
 */
export const ClienteListResponseSchema = z.object({
  data: z.array(ClienteSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
export type ClienteListResponse = z.infer<typeof ClienteListResponseSchema>;
