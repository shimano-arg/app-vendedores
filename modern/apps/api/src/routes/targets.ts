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

export const targetsRoute = new Hono<{ Variables: AuthVariables }>();

/**
 * Targets (R15 §9 Bloque C 3).
 *
 * Permisos (equiv legacy firestore.rules):
 *   - GET /targets, /targets/:vendedorId*: isReader() → todos los roles.
 *     Pero vendor-scoped: un vendedor solo ve lo suyo. assertVendorScope
 *     para endpoints detallados.
 *   - PUT /targets/:vendedorId/:year/:month: isAdminOrGerente() → admin.
 *   - DELETE idem.
 *   - GET/PUT /target-altas: isAdminOrGerente() || isInterno() || isVendor() →
 *     admin + vendedor/vde con su propio vendorKey.
 */

const VendedorYearMonthParam = z.object({
  vendedorId: z.string().min(1).max(64),
  year: z.coerce.number().int().min(2020).max(2100),
  month: z.coerce.number().int().min(0).max(11),
});
const VendedorParam = z.object({ vendedorId: z.string().min(1).max(64) });

targetsRoute.use('/targets', requireAuth, requireRole(['admin', 'reader', 'vendedor', 'vde']));
targetsRoute.use('/targets/*', requireAuth, requireRole(['admin', 'reader', 'vendedor', 'vde']));
targetsRoute.use(
  '/target-altas',
  requireAuth,
  requireRole(['admin', 'vendedor', 'vde']),
);
targetsRoute.use(
  '/target-altas/*',
  requireAuth,
  requireRole(['admin', 'vendedor', 'vde']),
);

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
  const repo = createTargetsRepository({});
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
    const repo = createTargetsRepository({});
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
    const repo = createTargetsRepository({});
    const cum = await repo.getCumulative(vendedorId, year, through);
    return c.json({ vendedorId, year, through, ...cum });
  },
);

// Write solo admin.
targetsRoute.put(
  '/targets/:vendedorId/:year/:month',
  requireRole(['admin']),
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
    const repo = createTargetsRepository({});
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
  requireRole(['admin']),
  zValidator('param', VendedorYearMonthParam),
  async (c) => {
    const { vendedorId, year, month } = c.req.valid('param');
    const repo = createTargetsRepository({});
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
    const repo = createTargetsRepository({});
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
    const repo = createTargetsRepository({});
    const result = await repo.upsertTargetAltas(vendedorId, payload.data);
    return c.json(result);
  },
);

// Exportamos helpers no-rout edge por conveniencia de tests.
export { VendedorParam };
