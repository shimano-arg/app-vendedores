import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  TargetQuerySchema,
  TargetUpsertSchema,
  TargetAltasUpsertSchema,
} from '@shimano/shared';
import {
  requireAuth,
  requireRole,
  assertVendorScope,
  type AuthVariables,
} from '../middleware/auth.js';
import { createTargetsRepository } from '../repositories/targets.repository.js';
import { getDb } from '../db.js';

export const targetsRoute = new Hono<{ Variables: AuthVariables }>();

/**
 * Targets (R15 §9 Bloque C 3).
 *
 * Permisos (equiv legacy firestore.rules match /targets):
 *   - allow read: isReader()  — admin + viewer + vendedor + interno + gerente
 *   - allow create, update: isAdminOrGerente()
 *   - allow delete: isAdminOrGerente()
 *
 * Mapeo legacy → modern (R22 Frente C, R22 §7):
 *   | Legacy  | Modern   | Puede POST /targets | Puede GET /targets |
 *   |---------|----------|---------------------|--------------------|
 *   | admin   | admin    | YES                 | YES                |
 *   | gerente | admin    | YES  (merge legacy) | YES                |
 *   | viewer  | reader   | NO                  | YES                |
 *   | interno | vendedor | solo si scope match | YES                |
 *   | vendedor| vendedor | solo si scope match | YES                |
 *
 * R22 §7: `reader` (apoyo/operaciones) es equivalente a `viewer` legacy:
 *   read-only sobre Targets. El drift H1 de R21 (reader podia POST /targets)
 *   queda corregido aqui excluyendo `reader` del whitelist en writes.
 *
 * R22 Frente C — WRITE_ROLES en un solo lugar para auditability:
 *   escrituras admin-only (gerente mapea a admin en modern canon).
 */

const VendedorYearMonthParam = z.object({
  vendedorId: z.string().min(1).max(64),
  year: z.coerce.number().int().min(2020).max(2100),
  month: z.coerce.number().int().min(0).max(11),
});
const VendedorParam = z.object({ vendedorId: z.string().min(1).max(64) });

/**
 * R22 Frente C — whitelist por verbo.
 *
 * READ: admin + reader + vendedor + vde (equiv isReader() legacy).
 * WRITE on /targets (POST/PUT/DELETE): admin ONLY (equiv isAdminOrGerente()
 *   legacy; gerente mergeado a admin en modern canon).
 * WRITE on /target-altas (PUT): admin + vendedor + vde (equiv legacy
 *   isAdminOrGerente() || isInterno() || isVendor()). VDI puede escribir
 *   su propio target-altas.
 */
const TARGETS_READ_ROLES = ['admin', 'reader', 'vendedor', 'vde'] as const;
const TARGETS_WRITE_ROLES = ['admin'] as const;
const TARGET_ALTAS_WRITE_ROLES = ['admin', 'vendedor', 'vde'] as const;

targetsRoute.use('/targets', requireAuth, requireRole(TARGETS_READ_ROLES));
targetsRoute.use('/targets/*', requireAuth, requireRole(TARGETS_READ_ROLES));
targetsRoute.use(
  '/target-altas',
  requireAuth,
  requireRole(TARGET_ALTAS_WRITE_ROLES),
);
targetsRoute.use(
  '/target-altas/*',
  requireAuth,
  requireRole(TARGET_ALTAS_WRITE_ROLES),
);

/**
 * R19 Frente D — POST /targets.
 *
 * Variante "ergonomica" para clientes externos (incl. E2E). Acepta payload:
 *   { vendedorId: string, periodo: 'YYYY-MM', montoMeta: number }
 * Internamente mapea a TargetUpsertSchema (year/month derivados de periodo).
 *
 * Regla auth equivalente al PUT per-vendedor/year/month:
 *   - admin crea para cualquier vendedor.
 *   - vendedor/vde solo puede crear el suyo (assertVendorScope).
 *   - Lo demas devuelve 403.
 *
 * Returns:
 *   - 201 target creado (o upsert sobre existente).
 *   - 400 validation_failed.
 *   - 403 vendor_scope_violation.
 *   - 409 si el payload esta vacio (segun regla v1335 -> delete seria el PUT).
 */
const PostTargetBodySchema = z.object({
  vendedorId: z.string().min(1).max(64),
  periodo: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'periodo debe ser YYYY-MM'),
  montoMeta: z.number().int().nonnegative().max(999_999_999_999),
  targetByFamily: z
    .object({
      REEL: z.number().int().nullable().optional(),
      CANAS: z.number().int().nullable().optional(),
      LINEAS: z.number().int().nullable().optional(),
    })
    .optional(),
  targetVisitas: z.number().int().nonnegative().nullable().optional(),
});

targetsRoute.post(
  '/targets',
  requireRole(TARGETS_WRITE_ROLES),
  zValidator('json', PostTargetBodySchema),
  async (c) => {
  const body = c.req.valid('json');
  const auth = c.get('auth');

  // R22 §7: requireRole(TARGETS_WRITE_ROLES) ya excluye reader (viewer
  // legacy) + vendedor/vde con 403 role_not_allowed. El vendor-scope
  // check queda como guard de defensa en profundidad si en el futuro
  // se vuelve a permitir vendedor/vde (NO recomendado; legacy es
  // admin/gerente only).
  if (
    (auth.role === 'vendedor' || auth.role === 'vde') &&
    !assertVendorScope(auth, body.vendedorId)
  ) {
    return c.json(
      {
        error: 'forbidden',
        code: 'vendor_scope_violation',
        requested: body.vendedorId,
        allowed: auth.vendorKey,
      },
      403,
    );
  }

  // Parse periodo YYYY-MM -> year + month (0-11 por convencion del schema).
  const [yearStr, monthStr] = body.periodo.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr) - 1; // schema usa 0-11.

  // Mapear a payload del upsert interno.
  // montoMeta se distribuye por default a REEL (ajustable via body.targetByFamily).
  const fam = body.targetByFamily ?? {};
  const payload = {
    year,
    month,
    targetByFamily: {
      REEL: fam.REEL ?? body.montoMeta,
      CANAS: fam.CANAS ?? null,
      LINEAS: fam.LINEAS ?? null,
    },
    targetVisitas: body.targetVisitas ?? null,
    updatedBy: auth.userId ?? null,
    updatedByEmail: null,
  };

  const parsed = TargetUpsertSchema.safeParse(payload);
  if (!parsed.success) {
    return c.json(
      {
        error: 'bad_request',
        code: 'validation_failed',
        issues: parsed.error.issues,
      },
      400,
    );
  }

  const repo = createTargetsRepository({ db: getDb() });
  const result = await repo.upsertTarget(body.vendedorId, parsed.data);
  if (result === null) {
    // Regla v1335: payload vacio -> delete. Para POST esto es un 409:
    // no tiene sentido "crear" un target vacio.
    return c.json(
      { error: 'conflict', code: 'empty_payload_for_post' },
      409,
    );
  }
  return c.json(result, 201);
});

targetsRoute.get('/targets', zValidator('query', TargetQuerySchema), async (c) => {
  const query = c.req.valid('query');
  const auth = c.get('auth');
  // Vendor scope: si un vendedor pide sin vendedorId, forzamos el suyo.
  // Si pide otro vendedorId, 403.
  if (auth.role === 'vendedor' || auth.role === 'vde') {
    if (query.vendedorId !== undefined && !assertVendorScope(auth, query.vendedorId)) {
      return c.json(
        {
          error: 'forbidden',
          code: 'vendor_scope_violation',
          requested: query.vendedorId,
          allowed: auth.vendorKey,
        },
        403,
      );
    }
    if (query.vendedorId === undefined && auth.vendorKey) {
      query.vendedorId = auth.vendorKey;
    }
  }
  const repo = createTargetsRepository({ db: getDb() });
  const result = await repo.listTargets(query);
  return c.json(result);
});

targetsRoute.get(
  '/targets/:vendedorId/:year/:month',
  zValidator('param', VendedorYearMonthParam),
  async (c) => {
    const { vendedorId, year, month } = c.req.valid('param');
    const auth = c.get('auth');
    if (
      (auth.role === 'vendedor' || auth.role === 'vde') &&
      !assertVendorScope(auth, vendedorId)
    ) {
      return c.json(
        {
          error: 'forbidden',
          code: 'vendor_scope_violation',
          requested: vendedorId,
          allowed: auth.vendorKey,
        },
        403,
      );
    }
    const repo = createTargetsRepository({ db: getDb() });
    const t = await repo.getByVendedorYearMonth(vendedorId, year, month);
    if (!t) return c.json({ error: 'target_not_found', vendedorId, year, month }, 404);
    return c.json(t);
  },
);

targetsRoute.get(
  '/targets/:vendedorId/cumulative/:year/:through',
  zValidator(
    'param',
    z.object({
      vendedorId: z.string().min(1).max(64),
      year: z.coerce.number().int().min(2020).max(2100),
      through: z.coerce.number().int().min(0).max(11),
    }),
  ),
  async (c) => {
    const { vendedorId, year, through } = c.req.valid('param');
    const auth = c.get('auth');
    if (
      (auth.role === 'vendedor' || auth.role === 'vde') &&
      !assertVendorScope(auth, vendedorId)
    ) {
      return c.json({ error: 'forbidden', code: 'vendor_scope_violation' }, 403);
    }
    const repo = createTargetsRepository({ db: getDb() });
    const cum = await repo.getCumulative(vendedorId, year, through);
    return c.json({ vendedorId, year, through, ...cum });
  },
);

// Write solo admin (R22 §7: admin+gerente legacy merge, reader/vendedor/vde EXCLUDE).
targetsRoute.put(
  '/targets/:vendedorId/:year/:month',
  requireRole(TARGETS_WRITE_ROLES),
  zValidator('param', VendedorYearMonthParam),
  async (c) => {
    const { vendedorId, year, month } = c.req.valid('param');
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return c.json({ error: 'bad_request', code: 'invalid_json' }, 400);
    }
    const payload = TargetUpsertSchema.safeParse({ ...body, year, month });
    if (!payload.success) {
      return c.json(
        { error: 'bad_request', code: 'validation_failed', issues: payload.error.issues },
        400,
      );
    }
    const repo = createTargetsRepository({ db: getDb() });
    const result = await repo.upsertTarget(vendedorId, payload.data);
    if (result === null) {
      // Regla v1335: payload vacio → delete.
      return c.json({ ok: true, deleted: true, vendedorId, year, month });
    }
    return c.json(result);
  },
);

targetsRoute.delete(
  '/targets/:vendedorId/:year/:month',
  requireRole(TARGETS_WRITE_ROLES),
  zValidator('param', VendedorYearMonthParam),
  async (c) => {
    const { vendedorId, year, month } = c.req.valid('param');
    const repo = createTargetsRepository({ db: getDb() });
    const empty = TargetUpsertSchema.parse({
      year,
      month,
      targetByFamily: { REEL: null, CANAS: null, LINEAS: null },
      targetVisitas: null,
      updatedBy: null,
      updatedByEmail: null,
    });
    await repo.upsertTarget(vendedorId, empty);
    return c.json({ ok: true, deleted: true, vendedorId, year, month });
  },
);

// ----- Target Altas (VDI) -----
targetsRoute.get(
  '/target-altas/:vendedorId/:year/:month',
  zValidator('param', VendedorYearMonthParam),
  async (c) => {
    const { vendedorId, year, month } = c.req.valid('param');
    const auth = c.get('auth');
    if (
      (auth.role === 'vendedor' || auth.role === 'vde') &&
      !assertVendorScope(auth, vendedorId)
    ) {
      return c.json({ error: 'forbidden', code: 'vendor_scope_violation' }, 403);
    }
    const repo = createTargetsRepository({ db: getDb() });
    const a = await repo.getTargetAltas(vendedorId, year, month);
    if (!a) return c.json({ error: 'target_altas_not_found', vendedorId, year, month }, 404);
    return c.json(a);
  },
);

targetsRoute.put(
  '/target-altas/:vendedorId/:year/:month',
  zValidator('param', VendedorYearMonthParam),
  async (c) => {
    const { vendedorId, year, month } = c.req.valid('param');
    const auth = c.get('auth');
    // VDI (vendedor) puede escribir el suyo; admin cualquier.
    if (
      (auth.role === 'vendedor' || auth.role === 'vde') &&
      !assertVendorScope(auth, vendedorId)
    ) {
      return c.json({ error: 'forbidden', code: 'vendor_scope_violation' }, 403);
    }
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return c.json({ error: 'bad_request', code: 'invalid_json' }, 400);
    }
    const payload = TargetAltasUpsertSchema.safeParse({ ...body, year, month });
    if (!payload.success) {
      return c.json(
        { error: 'bad_request', code: 'validation_failed', issues: payload.error.issues },
        400,
      );
    }
    const repo = createTargetsRepository({ db: getDb() });
    const result = await repo.upsertTargetAltas(vendedorId, payload.data);
    return c.json(result);
  },
);

// Exportamos helpers no-rout edge por conveniencia de tests.
export { VendedorParam };
