import { z } from 'zod';

/**
 * R15 §9 Bloque C (1) — Buyer.
 *
 * Equivalente conceptual a Firestore client_buyer_stats/{cardCode}
 * (ver firestore.rules match /client_buyer_stats/{cardCode}, linea
 * 1644; publisher en functions/core/buyer-stats-core.js).
 *
 * Shape por ventana (3/6/12/24m) y agregados por cliente. El
 * publisher ya aplica regla v1542 (NC no cuentan como factura, etc).
 * Aca solo definimos el contrato de lectura + replace.
 *
 * Reglas preservadas (del publisher):
 *   1. NC nunca cuenta como factura ni como compra.
 *   2. Fechas (primera/ultima/frecuencia/diasDesdeUltima) solo de
 *      INVOICE; en el schema cuando facturasCount == 0 estos campos
 *      pueden ser null.
 *   3. topSkus limite 200 por ventana (legacy v1351, Firestore 11MB).
 *   4. pctMonto en [0, 100].
 */

export const BuyerWindowEnum = z.union([
  z.literal(3),
  z.literal(6),
  z.literal(12),
  z.literal(24),
]);
export type BuyerWindow = z.infer<typeof BuyerWindowEnum>;

export const BuyerTopSkuSchema = z.object({
  sku: z.string().min(1).max(64),
  nombre: z.string().min(1),
  qty: z.number().finite().nonnegative(),
  monto: z.number().finite().nonnegative(),
  pctMonto: z.number().finite().min(0).max(100),
  categoria: z.string().min(1).max(64),
});
export type BuyerTopSku = z.infer<typeof BuyerTopSkuSchema>;

export const BuyerTopCategoriaSchema = z.object({
  categoria: z.string().min(1).max(64),
  monto: z.number().finite().nonnegative(),
  pctMonto: z.number().finite().min(0).max(100),
});
export type BuyerTopCategoria = z.infer<typeof BuyerTopCategoriaSchema>;

export const BuyerWindowStatsSchema = z
  .object({
    windowMonths: BuyerWindowEnum,
    montoTotal: z.number().finite().nonnegative(),
    montoBruto: z.number().finite().nonnegative(),
    notasCreditoArs: z.number().finite().nonpositive(),
    notasCreditoCount: z.number().int().nonnegative(),
    facturasCount: z.number().int().nonnegative(),
    montoPromedio: z.number().finite().nonnegative(),
    primeraCompra: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable(),
    ultimaCompra: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable(),
    frecuenciaDias: z.number().finite().nonnegative().nullable(),
    facturasPorMes: z.number().finite().nonnegative(),
    diasDesdeUltima: z.number().int().nonnegative().nullable(),
    topSkus: z.array(BuyerTopSkuSchema).max(200),
    topCategorias: z.array(BuyerTopCategoriaSchema).max(100),
  })
  .superRefine((data, ctx) => {
    // Regla v1542: si facturasCount === 0, todas las fechas deben ser null.
    if (data.facturasCount === 0) {
      if (data.primeraCompra !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['primeraCompra'],
          message: 'sin facturas: primeraCompra debe ser null',
        });
      }
      if (data.ultimaCompra !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ultimaCompra'],
          message: 'sin facturas: ultimaCompra debe ser null',
        });
      }
    }
    // Si hay ambas fechas, primera <= ultima.
    if (
      data.primeraCompra !== null &&
      data.ultimaCompra !== null &&
      data.primeraCompra > data.ultimaCompra
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['primeraCompra'],
        message: 'primeraCompra debe ser <= ultimaCompra',
      });
    }
    // Frecuencia requiere al menos 2 facturas (regla publisher).
    if (data.facturasCount < 2 && data.frecuenciaDias !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['frecuenciaDias'],
        message: 'frecuenciaDias solo se calcula con >= 2 facturas',
      });
    }
  });

export type BuyerWindowStats = z.infer<typeof BuyerWindowStatsSchema>;

export const BuyerStatsSchema = z.object({
  cardCode: z.string().min(1).max(64),
  cardName: z.string().min(1).max(256).nullable(),
  provincia: z.string().min(1).max(64).nullable(),
  localidad: z.string().min(1).max(128).nullable(),
  direccion: z.string().min(1).max(256).nullable(),
  lastRunAt: z.string().datetime().nullable(),
  windows: z.array(BuyerWindowStatsSchema),
});
export type BuyerStats = z.infer<typeof BuyerStatsSchema>;

export const BuyerQuerySchema = z.object({
  q: z.string().min(1).max(128).optional(),
  provincia: z.string().min(1).max(64).optional(),
  minMonto24m: z.coerce.number().finite().nonnegative().optional(),
  window: BuyerWindowEnum.optional(),
  limit: z.coerce.number().int().positive().max(200).default(50),
  offset: z.coerce.number().int().nonnegative().default(0),
});
export type BuyerQuery = z.infer<typeof BuyerQuerySchema>;

/**
 * Respuesta paginada de GET /buyer.
 * Para la lista damos una vista corta (sin topSkus de 200 filas cada
 * una). El detalle `/buyer/{cardCode}` devuelve el shape completo.
 */
export const BuyerListItemSchema = z.object({
  cardCode: z.string().min(1).max(64),
  cardName: z.string().min(1).max(256).nullable(),
  provincia: z.string().min(1).max(64).nullable(),
  montoTotal24m: z.number().finite().nonnegative(),
  facturasCount24m: z.number().int().nonnegative(),
  ultimaCompra: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  diasDesdeUltima: z.number().int().nonnegative().nullable(),
});
export type BuyerListItem = z.infer<typeof BuyerListItemSchema>;

export const BuyerListResponseSchema = z.object({
  data: z.array(BuyerListItemSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
export type BuyerListResponse = z.infer<typeof BuyerListResponseSchema>;

/**
 * POST /buyer/{cardCode}: body con el snapshot completo (admin).
 * Simula el escritor server-side que en legacy es el CF.
 */
export const BuyerUpsertSchema = BuyerStatsSchema.superRefine((data, ctx) => {
  const seen = new Set<BuyerWindow>();
  for (const w of data.windows) {
    if (seen.has(w.windowMonths)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['windows'],
        message: `ventana duplicada: ${w.windowMonths}m`,
      });
    }
    seen.add(w.windowMonths);
  }
});
export type BuyerUpsert = z.infer<typeof BuyerUpsertSchema>;
