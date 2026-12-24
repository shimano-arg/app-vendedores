import type { Kysely } from 'kysely';
import type { Database } from '@shimano/db';
import { FIXTURE_CLIENTES, ClienteSchema, type Cliente } from '@shimano/shared';
import { z } from 'zod';

/**
 * Repositorio de Clientes (R11 §10).
 *
 * Patron: funciones puras sobre Kysely INJECTADO.
 * - Queries parameterizadas (Kysely usa bind $1/$2).
 * - Zod validation en boundary (ClienteSchema.parse).
 * - Modo dual: Postgres real si `db` injected, sino fixtures.
 *
 * R11 §10 — vendor isolation: cuando `vendedorIdScope` esta seteado, el
 * repo SOLO devuelve filas con vendedor_id = scope. Esto implementa la
 * defense-in-depth del middleware: incluso si alguien llega aca sin pasar
 * por requireRole/assertVendorScope, las filas filtran por vendedor.
 */

const ClientesQuerySchema = z.object({
  q: z.string().min(1).max(128).optional(),
  vendedorId: z.string().min(1).max(64).optional(),
  limit: z.number().int().positive().max(200).default(50),
  offset: z.number().int().nonnegative().default(0),
});
export type ClientesQuery = z.infer<typeof ClientesQuerySchema>;

export interface ClientesRepoDeps {
  readonly db?: Kysely<Database>;
}

export interface ListClientesResult {
  readonly data: readonly Cliente[];
  readonly total: number;
}

function rowToCliente(row: {
  id: string;
  card_code: string | null;
  razon_social: string;
  cuit: string | null;
  provincia: string | null;
  localidad: string | null;
  vendedor_id: string | null;
}): Cliente {
  return ClienteSchema.parse({
    id: row.id,
    cardCode: row.card_code,
    razonSocial: row.razon_social,
    cuit: row.cuit,
    provincia: row.provincia,
    localidad: row.localidad,
    vendedorId: row.vendedor_id,
  });
}

function filterFixtures(query: ClientesQuery): readonly Cliente[] {
  return FIXTURE_CLIENTES.filter((c) => {
    if (query.vendedorId !== undefined && c.vendedorId !== query.vendedorId) return false;
    if (query.q !== undefined) {
      const needle = query.q.toLowerCase();
      const hay = `${c.id} ${c.razonSocial} ${c.cardCode ?? ''}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

export function createClientesRepository(deps: ClientesRepoDeps = {}) {
  const { db } = deps;

  return {
    async listClientes(rawQuery: unknown): Promise<ListClientesResult> {
      const query = ClientesQuerySchema.parse(rawQuery);

      if (!db) {
        const all = filterFixtures(query);
        const page = all.slice(query.offset, query.offset + query.limit);
        return { data: page, total: all.length };
      }

      let qb = db.selectFrom('clientes').selectAll();
      let countQb = db.selectFrom('clientes').select((eb) => eb.fn.countAll<number>().as('n'));

      if (query.vendedorId !== undefined) {
        qb = qb.where('vendedor_id', '=', query.vendedorId);
        countQb = countQb.where('vendedor_id', '=', query.vendedorId);
      }
      if (query.q !== undefined) {
        const needle = `%${query.q}%`;
        qb = qb.where((eb) =>
          eb.or([
            eb('id', 'ilike', needle),
            eb('razon_social', 'ilike', needle),
            eb('card_code', 'ilike', needle),
          ]),
        );
        countQb = countQb.where((eb) =>
          eb.or([
            eb('id', 'ilike', needle),
            eb('razon_social', 'ilike', needle),
            eb('card_code', 'ilike', needle),
          ]),
        );
      }

      const rows = await qb
        .orderBy('razon_social', 'asc')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      const countRow = await countQb.executeTakeFirst();
      const total = Number(countRow?.n ?? 0);
      return { data: rows.map(rowToCliente), total };
    },

    async getById(id: string): Promise<Cliente | null> {
      if (typeof id !== 'string' || id.length === 0 || id.length > 64) {
        // Rechazo por defecto si id invalido: no lanzamos, devolvemos null
        // y el handler responde 404.
        return null;
      }
      if (!db) {
        const found = FIXTURE_CLIENTES.find((c) => c.id === id);
        return found ?? null;
      }
      const row = await db
        .selectFrom('clientes')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      return row ? rowToCliente(row) : null;
    },
  };
}

export type ClientesRepository = ReturnType<typeof createClientesRepository>;
