import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { PedidoCreateSchema } from '@shimano/shared';

export const pedidosRoute = new Hono();

/**
 * POST /pedidos
 * Crea un pedido (en el scaffold, solo valida y ecoa con un id sintetico).
 *
 * En produccion:
 * - Inserta en Postgres via Kysely dentro de una transaccion.
 * - Emite NOTIFY pedidos_channel para fanout SSE.
 * - Opcionalmente proxea a SAP Service Layer si cardCode valido.
 */
pedidosRoute.post(
  '/pedidos',
  zValidator('json', PedidoCreateSchema),
  (c) => {
    const body = c.req.valid('json');
    const pedidoId = `pedido-${crypto.randomUUID()}`;
    return c.json(
      {
        id: pedidoId,
        createdAt: new Date().toISOString(),
        ...body,
        state: 'pending',
      },
      201,
    );
  },
);
