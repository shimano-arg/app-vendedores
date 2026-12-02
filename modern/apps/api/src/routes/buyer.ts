import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { BuyerQuerySchema, BuyerUpsertSchema } from '@shimano/shared';
import { requireAuth, requireRole, type AuthVariables } from '../middleware/auth.js';
import { createBuyerRepository } from '../repositories/buyer.repository.js';
import { getDb } from '../db.js';

export const buyerRoute = new Hono<{ Variables: AuthVariables }>();

/**
 * Buyer (R15 §9 Bloque C 1).
 *
 * Permisos (equiv legacy firestore.rules match /client_buyer_stats):
 *   - GET /buyer, /buyer/:cardCode: isReader() → requireRole todos los roles.
 *   - POST /buyer/:cardCode (upsert): write solo CF via admin SDK → requireRole admin.
 *   - DELETE /buyer/:cardCode: equivalente admin.
 *
 * Simplificacion: no hay vendor_scoped porque la lectura es global (una
 * decision explicita de Mariano en legacy).
 */

const CardCodeParam = z.object({ cardCode: z.string().min(1).max(64) });

buyerRoute.use('/buyer', requireAuth, requireRole(['admin', 'reader', 'vendedor', 'vde']));
buyerRoute.use('/buyer/*', requireAuth, requireRole(['admin', 'reader', 'vendedor', 'vde']));

buyerRoute.get('/buyer', zValidator('query', BuyerQuerySchema), async (c) => {
  const query = c.req.valid('query');
  const repo = createBuyerRepository({ db: getDb() });
  const result = await repo.listBuyers(query);
  return c.json(result);
});

buyerRoute.get(
  '/buyer/:cardCode',
  zValidator('param', CardCodeParam),
  async (c) => {
    const { cardCode } = c.req.valid('param');
    const repo = createBuyerRepository({ db: getDb() });
    const stats = await repo.getBuyerByCardCode(cardCode);
    if (!stats) {
      return c.json({ error: 'buyer_not_found', cardCode }, 404);
    }
    return c.json(stats);
  },
);

// Write solo admin. Simula el CF nocturno server-side.
const writeOnlyAdmin = requireRole(['admin']);

buyerRoute.post(
  '/buyer/:cardCode',
  writeOnlyAdmin,
  zValidator('param', CardCodeParam),
  zValidator('json', BuyerUpsertSchema),
  async (c) => {
    const { cardCode } = c.req.valid('param');
    const payload = c.req.valid('json');
    if (payload.cardCode !== cardCode) {
      return c.json(
        { error: 'bad_request', code: 'cardcode_mismatch', param: cardCode, body: payload.cardCode },
        400,
      );
    }
    const repo = createBuyerRepository({ db: getDb() });
    const result = await repo.upsertBuyer(payload);
    return c.json(result, 201);
  },
);

buyerRoute.delete(
  '/buyer/:cardCode',
  writeOnlyAdmin,
  zValidator('param', CardCodeParam),
  async (c) => {
    const { cardCode } = c.req.valid('param');
    const repo = createBuyerRepository({ db: getDb() });
    const ok = await repo.deleteBuyer(cardCode);
    if (!ok) return c.json({ error: 'buyer_not_found', cardCode }, 404);
    return c.json({ ok: true, cardCode });
  },
);
