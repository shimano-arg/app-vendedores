import { z } from 'zod';

/**
 * R15 §9 Bloque C (3) — Targets.
 *
 * Equivalente conceptual a Firestore targets/{docId} (ver
 * firestore.rules 817-821 + src/domains/targets.js). Reglas
 * comerciales observadas:
 *
 *   1. targetArs es la suma calculada de familias (retro-compat
 *      con v_targets y PBI).
 *   2. Si todas las familias y visitas quedan vacias → borrar el doc.
 *   3. Valores ARS: >= 0 o null. targetVisitas entero >= 0.
 *   4. NO combinar targets de proxies (v1335): Pachi tiene su
 *      propio target y no suma a Santiago.
 */

export const TargetFamiliaEnum = z.enum(['REEL', 'CANAS', 'LINEAS']);
export type TargetFamilia = z.infer<typeof TargetFamiliaEnum>;

export const TargetByFamilySchema = z.object({
  REEL: z.number().finite().nonnegative().nullable(),
  CANAS: z.number().finite().nonnegative().nullable(),
  LINEAS: z.number().finite().nonnegative().nullable(),
});
export type TargetByFamily = z.infer<typeof TargetByFamilySchema>;

const EMAIL_RX = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export const TargetSchema = z
  .object({
    vendedorId: z.string().min(1).max(64),
    year: z.number().int().min(2020).max(2100),
    month: z.number().int().min(0).max(11),
    targetArs: z.number().finite().nonnegative(),
    targetByFamily: TargetByFamilySchema,
    targetVisitas: z.number().int().nonnegative().nullable(),
    updatedBy: z.string().min(1).max(128).nullable(),
    updatedByEmail: z
      .string()
      .regex(EMAIL_RX, 'email invalido')
      .nullable(),
    legacyDocId: z.string().min(1).max(128).nullable(),
  })
  .superRefine((data, ctx) => {
    // targetArs debe aproximarse a la suma de familias asignadas.
    const asignados = [
      data.targetByFamily.REEL,
      data.targetByFamily.CANAS,
      data.targetByFamily.LINEAS,
    ].filter((v): v is number => v !== null);
    if (asignados.length > 0) {
      const sum = asignados.reduce((acc, v) => acc + v, 0);
      // Tolerancia 1 ARS por redondeo entero.
      if (Math.abs(sum - data.targetArs) > 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['targetArs'],
          message: `targetArs (${data.targetArs}) debe igualar la suma de familias asignadas (${sum})`,
        });
      }
    }
  });
export type Target = z.infer<typeof TargetSchema>;

export const TargetQuerySchema = z.object({
  vendedorId: z.string().min(1).max(64).optional(),
  year: z.coerce.number().int().min(2020).max(2100).optional(),
  month: z.coerce.number().int().min(0).max(11).optional(),
  limit: z.coerce.number().int().positive().max(200).default(50),
  offset: z.coerce.number().int().nonnegative().default(0),
});
export type TargetQuery = z.infer<typeof TargetQuerySchema>;

export const TargetListResponseSchema = z.object({
  data: z.array(TargetSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
export type TargetListResponse = z.infer<typeof TargetListResponseSchema>;

/**
 * PUT /targets/{vendedorId}/{year}/{month}: upsert + regla delete
 * cuando todo esta vacio.
 */
export const TargetUpsertSchema = z
  .object({
    year: z.number().int().min(2020).max(2100),
    month: z.number().int().min(0).max(11),
    targetByFamily: TargetByFamilySchema,
    targetVisitas: z.number().int().nonnegative().nullable(),
    updatedBy: z.string().min(1).max(128).nullable(),
    updatedByEmail: z
      .string()
      .regex(EMAIL_RX, 'email invalido')
      .nullable(),
  })
  .transform((data) => {
    // targetArs se deriva: no se acepta del cliente para evitar drift.
    const sum =
      (data.targetByFamily.REEL ?? 0) +
      (data.targetByFamily.CANAS ?? 0) +
      (data.targetByFamily.LINEAS ?? 0);
    return {
      ...data,
      targetArs: sum,
    };
  });
export type TargetUpsert = z.infer<typeof TargetUpsertSchema>;

/**
 * helper: regla v1335 - el doc esta "vacio" si todas las familias
 * y visitas son null. En ese caso el endpoint debe DELETE.
 */
export function isTargetEmpty(upsert: TargetUpsert): boolean {
  return (
    upsert.targetByFamily.REEL === null &&
    upsert.targetByFamily.CANAS === null &&
    upsert.targetByFamily.LINEAS === null &&
    upsert.targetVisitas === null
  );
}

/**
 * docId legacy (para cruce paridad). Replicado verbatim de
 * src/domains/targets.js targetDocId().
 */
export function targetLegacyDocId(vendorKey: string, year: number, monthIdx: number): string {
  const norm = vendorKey
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  return `${norm}_${year}_${String(monthIdx).padStart(2, '0')}`;
}

// ------------------------------------------------------------
// Target Altas (VDI)
// ------------------------------------------------------------
export const TargetAltasSchema = z
  .object({
    vendedorId: z.string().min(1).max(64),
    year: z.number().int().min(2020).max(2100),
    month: z.number().int().min(0).max(11),
    altaIds: z.array(z.string().min(1).max(64)).max(500),
    updatedBy: z.string().min(1).max(128).nullable(),
  })
  .superRefine((data, ctx) => {
    const set = new Set(data.altaIds);
    if (set.size !== data.altaIds.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['altaIds'],
        message: 'altaIds duplicado',
      });
    }
  });
export type TargetAltas = z.infer<typeof TargetAltasSchema>;

export const TargetAltasUpsertSchema = z.object({
  year: z.number().int().min(2020).max(2100),
  month: z.number().int().min(0).max(11),
  altaIds: z.array(z.string().min(1).max(64)).max(500),
  updatedBy: z.string().min(1).max(128).nullable(),
});
export type TargetAltasUpsert = z.infer<typeof TargetAltasUpsertSchema>;
