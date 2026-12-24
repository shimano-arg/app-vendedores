import { z } from 'zod';

/**
 * Vendedor: agente comercial Shimano.
 * Equivalente conceptual a los docs Firestore /vendedores actuales
 * (ver project_app_vendedores.md y project_pachi_split_sar.md).
 *
 * email puede ser null en cuentas proxy (ej. VDE sin login propio).
 * zona puede ser null para vendedores sin territorio asignado.
 */
export const VendedorSchema = z.object({
  id: z.string().min(1).max(64),
  nombre: z.string().min(1).max(128),
  email: z.string().email().nullable(),
  zona: z.string().max(64).nullable(),
  activo: z.boolean(),
});

export type Vendedor = z.infer<typeof VendedorSchema>;

/**
 * Respuesta de GET /vendedor (listado).
 */
export const VendedorListResponseSchema = z.object({
  data: z.array(VendedorSchema),
  total: z.number().int().nonnegative(),
});
export type VendedorListResponse = z.infer<typeof VendedorListResponseSchema>;
