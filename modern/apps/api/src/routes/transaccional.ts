import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  PedidoCreateSchema,
  PedidoConfirmSchema,
  AsigAssignSchema,
  AsigReleaseSchema,
  WaitlistCreateSchema,
  WaitlistMaterializeSchema,
  RepartoCreateSchema,
  RepartoAddItemSchema,
  RepartoMarkDeliveredSchema,
} from '@shimano/shared';
import {
  requireAuth,
  requireRole,
  assertVendorScope,
  type AuthVariables,
} from '../middleware/auth.js';
import {
  createPedidosTxRepository,
  PedidoNotFoundError,
  PedidoAccessDeniedError,
  PedidoInvalidStateError,
  CommitVersionConflictError,
} from '../repositories/pedidos-tx.repository.js';
import {
  createStockRepository,
  InsufficientStockError,
} from '../repositories/stock.repository.js';
import {
  createAsigRepository,
  AsigPermissionError,
  AsigNotFoundError,
} from '../repositories/asig.repository.js';
import { createBackorderRepository } from '../repositories/backorder.repository.js';
import {
  createWaitlistRepository,
  WaitlistNotFoundError,
  WaitlistAccessDeniedError,
  WaitlistAlreadyMaterializedError,
} from '../repositories/waitlist.repository.js';
import {
  createRepartoRepository,
  RepartoNotFoundError,
  RepartoItemNotFoundError,
  RepartoInvalidStateError,
} from '../repositories/reparto.repository.js';
import { env } from '../env.js';

/**
 * R14 Bloque B — rutas transaccionales.
 *
 * Todas requieren auth. Las que cambian state requieren rol (vendedor/admin).
 * Las de ASIG y reparto son admin-only (ver I9).
 *
 * Shared singletons (module-scope): en fixture mode garantizan determinismo
 * entre tests dentro del mismo proceso. Para producción con DB se inyectan
 * via deps en `buildApp` (TODO cuando se integre con Pool).
 */

const stockRepo = createStockRepository();
const backorderRepo = createBackorderRepository();
// Empezar con fixture limpio; los BOs reales los agrega confirm().
backorderRepo._fixtureReset();
const pedidosTxRepo = createPedidosTxRepository({ stockRepo, backorderRepo });
const asigRepo = createAsigRepository({ stockRepo });
const waitlistRepo = createWaitlistRepository();
const repartoRepo = createRepartoRepository({ stockRepo, asigRepo });

/** Exportado para tests que necesitan reset / stock-fixture-set. */
export const _repos = {
  stockRepo,
  pedidosTxRepo,
  asigRepo,
  backorderRepo,
  waitlistRepo,
  repartoRepo,
};

export const transaccionalRoute = new Hono<{ Variables: AuthVariables }>();

// Todas las rutas requieren auth.
transaccionalRoute.use('/tx/*', requireAuth);

// ================================================================
// PEDIDOS (tx)
// ================================================================

transaccionalRoute.post(
  '/tx/pedidos',
  requireRole(['admin', 'vendedor', 'vde']),
  zValidator('json', PedidoCreateSchema.extend({ syncBatchId: z.string().max(64).optional() })),
  async (c) => {
    const body = c.req.valid('json');
    const auth = c.get('auth');
    if (!assertVendorScope(auth, body.vendedorId)) {
      return c.json({ error: 'forbidden', code: 'vendor_scope_mismatch' }, 403);
    }
    const pedido = await pedidosTxRepo.create({
      vendedorId: body.vendedorId,
      clienteId: body.clienteId,
      lineas: body.lineas.map((l) => ({
        sku: l.sku,
        cantidad: l.cantidad,
        precioUnitario: l.precioUnitario,
      })),
      notas: body.notas,
      syncBatchId: body.syncBatchId,
    });
    return c.json(pedido, 201);
  },
);

transaccionalRoute.get(
  '/tx/pedidos/:id',
  zValidator('param', z.object({ id: z.string().min(1).max(64) })),
  async (c) => {
    const { id } = c.req.valid('param');
    const auth = c.get('auth');
    const pedido = await pedidosTxRepo.getById(id);
    if (!pedido) return c.json({ error: 'not_found' }, 404);
    if (!assertVendorScope(auth, pedido.vendedorId)) {
      return c.json({ error: 'forbidden', code: 'vendor_scope_mismatch' }, 403);
    }
    return c.json(pedido);
  },
);

transaccionalRoute.post(
  '/tx/pedidos/:id/confirm',
  requireRole(['admin', 'vendedor']),
  zValidator('param', z.object({ id: z.string().min(1).max(64) })),
  zValidator(
    'json',
    PedidoConfirmSchema.extend({
      /**
       * R24 P11.G — expected commit_version (optimistic lock).
       * Si viene junto con header If-Match, el body tiene prioridad.
       */
      expectedVersion: z.number().int().nonnegative().optional(),
    }),
  ),
  async (c) => {
    const { id } = c.req.valid('param');
    const auth = c.get('auth');
    const body = c.req.valid('json');

    // R24 P11.G — resolver expectedVersion desde body o header If-Match.
    let expectedVersion: number | undefined = body.expectedVersion;
    if (expectedVersion === undefined) {
      const ifMatch = c.req.header('if-match');
      if (ifMatch !== undefined) {
        // Normalizar: puede venir con comillas (ETag style) o sin.
        const raw = ifMatch.replace(/^W\//, '').replace(/^"|"$/g, '').trim();
        const parsed = Number.parseInt(raw, 10);
        if (!Number.isFinite(parsed) || parsed < 0) {
          return c.json({ error: 'bad_request', code: 'invalid_if_match' }, 400);
        }
        expectedVersion = parsed;
      }
    }

    try {
      const pedido = await pedidosTxRepo.confirm(id, {
        byVendorKey: auth.vendorKey ?? '',
        isAdmin: auth.role === 'admin',
        expectedVersion,
      });
      return c.json(pedido);
    } catch (err) {
      if (err instanceof PedidoNotFoundError) return c.json({ error: 'not_found', code: err.code }, 404);
      if (err instanceof PedidoAccessDeniedError) return c.json({ error: 'forbidden', code: err.code }, 403);
      if (err instanceof CommitVersionConflictError)
        return c.json(
          {
            error: 'conflict',
            code: err.code,
            expected: err.expected,
            actual: err.actual,
          },
          409,
        );
      if (err instanceof PedidoInvalidStateError) return c.json({ error: 'conflict', code: err.code }, 409);
      if (err instanceof InsufficientStockError)
        return c.json({ error: 'conflict', code: err.code, sku: err.sku }, 409);
      throw err;
    }
  },
);

transaccionalRoute.delete(
  '/tx/pedidos/:id',
  requireRole(['admin', 'vendedor']),
  zValidator('param', z.object({ id: z.string().min(1).max(64) })),
  async (c) => {
    const { id } = c.req.valid('param');
    const auth = c.get('auth');
    try {
      const pedido = await pedidosTxRepo.cancel(id, {
        byVendorKey: auth.vendorKey ?? '',
        isAdmin: auth.role === 'admin',
      });
      return c.json(pedido);
    } catch (err) {
      if (err instanceof PedidoNotFoundError) return c.json({ error: 'not_found', code: err.code }, 404);
      if (err instanceof PedidoAccessDeniedError) return c.json({ error: 'forbidden', code: err.code }, 403);
      if (err instanceof PedidoInvalidStateError) return c.json({ error: 'conflict', code: err.code }, 409);
      throw err;
    }
  },
);

transaccionalRoute.get('/tx/pedidos', async (c) => {
  const auth = c.get('auth');
  const list = await pedidosTxRepo.listByVendor(auth.vendorKey, auth.role === 'admin');
  return c.json({ data: list, total: list.length });
});

// ================================================================
// R18 §11 — PEDIDO LINES (edit draft/pending only)
// ================================================================

const PedidoLineInputSchema = z.object({
  sku: z.string().min(3).max(32),
  cantidad: z.number().int().positive().max(100000),
  precioUnitario: z.number().nonnegative().max(1e10),
});

const PedidoLinePatchSchema = z
  .object({
    cantidad: z.number().int().positive().max(100000).optional(),
    precioUnitario: z.number().nonnegative().max(1e10).optional(),
  })
  .refine((v) => v.cantidad !== undefined || v.precioUnitario !== undefined, {
    message: 'at_least_one_field_required',
  });

transaccionalRoute.post(
  '/tx/pedidos/:id/lines',
  requireRole(['admin', 'vendedor', 'vde']),
  zValidator('param', z.object({ id: z.string().min(1).max(64) })),
  zValidator('json', PedidoLineInputSchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const line = c.req.valid('json');
    const auth = c.get('auth');
    try {
      const updated = await pedidosTxRepo.addLine(id, line, {
        byVendorKey: auth.vendorKey ?? '',
        isAdmin: auth.role === 'admin',
      });
      return c.json(updated, 201);
    } catch (err) {
      if (err instanceof PedidoNotFoundError) return c.json({ error: 'not_found', code: err.code }, 404);
      if (err instanceof PedidoAccessDeniedError) return c.json({ error: 'forbidden', code: err.code }, 403);
      if (err instanceof PedidoInvalidStateError) return c.json({ error: 'conflict', code: err.code }, 409);
      throw err;
    }
  },
);

transaccionalRoute.patch(
  '/tx/pedidos/:id/lines/:lineId',
  requireRole(['admin', 'vendedor', 'vde']),
  zValidator('param', z.object({ id: z.string().min(1).max(64), lineId: z.string().min(1).max(64) })),
  zValidator('json', PedidoLinePatchSchema),
  async (c) => {
    const { id, lineId } = c.req.valid('param');
    const patch = c.req.valid('json');
    const auth = c.get('auth');
    try {
      const updated = await pedidosTxRepo.updateLine(id, lineId, patch, {
        byVendorKey: auth.vendorKey ?? '',
        isAdmin: auth.role === 'admin',
      });
      return c.json(updated);
    } catch (err) {
      if (err instanceof PedidoNotFoundError) return c.json({ error: 'not_found', code: err.code }, 404);
      if (err instanceof PedidoAccessDeniedError) return c.json({ error: 'forbidden', code: err.code }, 403);
      if (err instanceof PedidoInvalidStateError) return c.json({ error: 'conflict', code: err.code }, 409);
      throw err;
    }
  },
);

transaccionalRoute.delete(
  '/tx/pedidos/:id/lines/:lineId',
  requireRole(['admin', 'vendedor', 'vde']),
  zValidator('param', z.object({ id: z.string().min(1).max(64), lineId: z.string().min(1).max(64) })),
  async (c) => {
    const { id, lineId } = c.req.valid('param');
    const auth = c.get('auth');
    try {
      const updated = await pedidosTxRepo.deleteLine(id, lineId, {
        byVendorKey: auth.vendorKey ?? '',
        isAdmin: auth.role === 'admin',
      });
      return c.json(updated);
    } catch (err) {
      if (err instanceof PedidoNotFoundError) return c.json({ error: 'not_found', code: err.code }, 404);
      if (err instanceof PedidoAccessDeniedError) return c.json({ error: 'forbidden', code: err.code }, 403);
      if (err instanceof PedidoInvalidStateError) return c.json({ error: 'conflict', code: err.code }, 409);
      throw err;
    }
  },
);

// ================================================================
// STOCK (read-only)
// ================================================================

transaccionalRoute.get(
  '/tx/stock/:sku',
  zValidator('param', z.object({ sku: z.string().min(3).max(32) })),
  zValidator('query', z.object({ deposito: z.string().min(1).max(32).default('11') })),
  async (c) => {
    const { sku } = c.req.valid('param');
    const { deposito } = c.req.valid('query');
    const levels = await stockRepo.getLevels(sku, deposito);
    if (!levels) return c.json({ error: 'not_found' }, 404);
    return c.json(levels);
  },
);

// ================================================================
// ASIG (admin-only)
// ================================================================

transaccionalRoute.post(
  '/tx/asig/assign',
  requireRole(['admin']),
  zValidator('json', AsigAssignSchema),
  async (c) => {
    const body = c.req.valid('json');
    const auth = c.get('auth');
    try {
      const rec = await asigRepo.assign({
        pedidoId: body.pedidoId,
        pedidoLineaId: body.pedidoLineaId,
        sku: body.sku,
        deposito: body.deposito,
        qty: body.qty,
        byUserId: auth.userId,
        isAdmin: true,
      });
      return c.json(rec, 201);
    } catch (err) {
      if (err instanceof AsigPermissionError) return c.json({ error: 'forbidden', code: err.code }, 403);
      if (err instanceof InsufficientStockError)
        return c.json({ error: 'conflict', code: err.code, sku: err.sku }, 409);
      throw err;
    }
  },
);

transaccionalRoute.post(
  '/tx/asig/release',
  requireRole(['admin']),
  zValidator('json', AsigReleaseSchema),
  async (c) => {
    const body = c.req.valid('json');
    try {
      await asigRepo.release(body.asigId, { isAdmin: true });
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof AsigNotFoundError) return c.json({ error: 'not_found', code: err.code }, 404);
      if (err instanceof AsigPermissionError) return c.json({ error: 'forbidden', code: err.code }, 403);
      throw err;
    }
  },
);

transaccionalRoute.get(
  '/tx/asig/pedido/:pedidoId',
  zValidator('param', z.object({ pedidoId: z.string().min(1).max(64) })),
  async (c) => {
    const { pedidoId } = c.req.valid('param');
    const auth = c.get('auth');
    const pedido = await pedidosTxRepo.getById(pedidoId);
    if (!pedido) return c.json({ error: 'not_found' }, 404);
    if (!assertVendorScope(auth, pedido.vendedorId)) {
      return c.json({ error: 'forbidden', code: 'vendor_scope_mismatch' }, 403);
    }
    const list = await asigRepo.listByPedido(pedidoId);
    return c.json({ data: list, total: list.length });
  },
);

// ================================================================
// BACKORDER (read)
// ================================================================

transaccionalRoute.get(
  '/tx/backorder/pedido/:pedidoId',
  zValidator('param', z.object({ pedidoId: z.string().min(1).max(64) })),
  async (c) => {
    const { pedidoId } = c.req.valid('param');
    const auth = c.get('auth');
    const pedido = await pedidosTxRepo.getById(pedidoId);
    if (!pedido) return c.json({ error: 'not_found' }, 404);
    if (!assertVendorScope(auth, pedido.vendedorId)) {
      return c.json({ error: 'forbidden', code: 'vendor_scope_mismatch' }, 403);
    }
    const list = await backorderRepo.listByPedido(pedidoId);
    return c.json({ data: list, total: list.length });
  },
);

transaccionalRoute.get(
  '/tx/backorder/sku/:sku',
  requireRole(['admin']),
  zValidator('param', z.object({ sku: z.string().min(3).max(32) })),
  async (c) => {
    const { sku } = c.req.valid('param');
    const list = await backorderRepo.listOpenBySku(sku);
    return c.json({ data: list, total: list.length });
  },
);

// ================================================================
// WAITLIST
// ================================================================

transaccionalRoute.post(
  '/tx/waitlists',
  requireRole(['admin', 'vendedor', 'vde']),
  zValidator('json', WaitlistCreateSchema),
  async (c) => {
    const body = c.req.valid('json');
    const auth = c.get('auth');
    if (!assertVendorScope(auth, body.vendedorId)) {
      return c.json({ error: 'forbidden', code: 'vendor_scope_mismatch' }, 403);
    }
    const w = await waitlistRepo.create({
      vendedorId: body.vendedorId,
      clienteId: body.clienteId,
      items: body.items,
      notas: body.notas,
    });
    return c.json(w, 201);
  },
);

transaccionalRoute.get(
  '/tx/waitlists/:id',
  zValidator('param', z.object({ id: z.string().min(1).max(64) })),
  async (c) => {
    const { id } = c.req.valid('param');
    const auth = c.get('auth');
    const w = await waitlistRepo.getById(id);
    if (!w) return c.json({ error: 'not_found' }, 404);
    if (!assertVendorScope(auth, w.vendedorId)) {
      return c.json({ error: 'forbidden', code: 'vendor_scope_mismatch' }, 403);
    }
    return c.json(w);
  },
);

transaccionalRoute.get('/tx/waitlists', async (c) => {
  const auth = c.get('auth');
  const list = await waitlistRepo.listByVendor(auth.vendorKey, auth.role === 'admin');
  return c.json({ data: list, total: list.length });
});

transaccionalRoute.post(
  '/tx/waitlists/materialize',
  requireRole(['admin', 'vendedor']),
  zValidator('json', WaitlistMaterializeSchema),
  async (c) => {
    const { waitlistId } = c.req.valid('json');
    const auth = c.get('auth');
    const w = await waitlistRepo.getById(waitlistId);
    if (!w) return c.json({ error: 'not_found' }, 404);
    if (!assertVendorScope(auth, w.vendedorId)) {
      return c.json({ error: 'forbidden', code: 'vendor_scope_mismatch' }, 403);
    }
    if (w.materializedPedidoId) {
      return c.json({ error: 'conflict', code: 'already_materialized', pedidoId: w.materializedPedidoId }, 409);
    }

    // Crea pedido con las mismas líneas.
    const pedido = await pedidosTxRepo.create({
      vendedorId: w.vendedorId,
      clienteId: w.clienteId,
      lineas: w.items.map((i) => ({
        sku: i.sku,
        cantidad: i.cantidad,
        precioUnitario: i.precioUnitario,
      })),
      notas: w.notas ?? undefined,
      source: 'waitlist',
    });
    try {
      await waitlistRepo.markMaterialized(waitlistId, pedido.id, {
        byVendorKey: auth.vendorKey,
        isAdmin: auth.role === 'admin',
      });
    } catch (err) {
      if (err instanceof WaitlistNotFoundError) return c.json({ error: 'not_found', code: err.code }, 404);
      if (err instanceof WaitlistAccessDeniedError) return c.json({ error: 'forbidden', code: err.code }, 403);
      if (err instanceof WaitlistAlreadyMaterializedError) return c.json({ error: 'conflict', code: err.code }, 409);
      throw err;
    }
    return c.json({ pedido, waitlistId }, 201);
  },
);

// ================================================================
// REPARTO (admin-only — Pablo + futuras cuentas de depósito)
// ================================================================

transaccionalRoute.post(
  '/tx/repartos',
  requireRole(['admin']),
  zValidator('json', RepartoCreateSchema),
  async (c) => {
    const body = c.req.valid('json');
    const r = await repartoRepo.create({
      ruta: body.ruta,
      choferId: body.choferId,
      fechaSalida: body.fechaSalida,
    });
    return c.json(r, 201);
  },
);

transaccionalRoute.get(
  '/tx/repartos/:id',
  requireRole(['admin']),
  zValidator('param', z.object({ id: z.string().min(1).max(64) })),
  async (c) => {
    const { id } = c.req.valid('param');
    const r = await repartoRepo.getById(id);
    if (!r) return c.json({ error: 'not_found' }, 404);
    const items = await repartoRepo.listItems(id);
    return c.json({ reparto: r, items });
  },
);

transaccionalRoute.post(
  '/tx/repartos/items',
  requireRole(['admin']),
  zValidator('json', RepartoAddItemSchema),
  async (c) => {
    const body = c.req.valid('json');
    try {
      const item = await repartoRepo.addItem(body.repartoId, body.stockAsignadoId, body.qtyAEntregar);
      return c.json(item, 201);
    } catch (err) {
      if (err instanceof RepartoNotFoundError) return c.json({ error: 'not_found', code: err.code }, 404);
      if (err instanceof RepartoInvalidStateError) return c.json({ error: 'conflict', code: err.code }, 409);
      throw err;
    }
  },
);

transaccionalRoute.post(
  '/tx/repartos/items/mark-delivered',
  requireRole(['admin']),
  zValidator('json', RepartoMarkDeliveredSchema),
  async (c) => {
    const body = c.req.valid('json');

    // R24 D3: feature gate until explicit sign-off
    // Legacy reparto es all-or-nothing + allowSobrante. Mientras el flag esté
    // off, el backend rechaza qtyEntregada intermedia y no confía en la UI:
    // cualquier header de bypass (X-Internal-Call, etc.) sigue bloqueado.
    const current = await repartoRepo.getItem(body.repartoItemId);
    if (!current) {
      return c.json({ error: 'not_found', code: 'reparto_item_not_found' }, 404);
    }
    if (!env.REPARTO_PARCIAL_ENABLED) {
      const isAllOrNothing =
        body.qtyEntregada === 0 || body.qtyEntregada === current.qtyAEntregar;
      if (!isAllOrNothing) {
        return c.json(
          {
            error: 'partial_delivery_disabled',
            code: 'reparto_partial_disabled',
          },
          400,
        );
      }
    }

    try {
      const item = await repartoRepo.markDelivered(body.repartoItemId, body.qtyEntregada);
      return c.json(item);
    } catch (err) {
      if (err instanceof RepartoItemNotFoundError) return c.json({ error: 'not_found', code: err.code }, 404);
      throw err;
    }
  },
);
