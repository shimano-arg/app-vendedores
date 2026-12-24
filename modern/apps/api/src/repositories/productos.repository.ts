import type { Kysely } from 'kysely';
import type { Database } from '@shimano/db';
import {
  FIXTURE_PRODUCTOS,
  ProductoSchema,
  ProductoQuerySchema,
  SKU_REGEX,
  type Producto,
  type ProductoQuery,
} from '@shimano/shared';

/**
 * Repositorio de Productos (R11 §10).
 *
 * Mismo contrato que catalog.repository.ts pero expuesto como modulo
 * separado para que `productos.ts` route pueda migrar a persistencia real
 * sin tocar `catalog.ts`.
 *
 * Patron:
 * - Modo dual Kysely/fixtures.
 * - Queries parameterizadas (zero SQLi).
 * - Zod en boundary (ProductoSchema.parse + ProductoQuerySchema.parse).
 */

export interface ProductosRepoDeps {
  readonly db?: Kysely<Database>;
}

export interface ListProductosResult {
  readonly data: readonly Producto[];
  readonly total: number;
}

function rowToProducto(row: {
  sku: string;
  nombre: string;
  marca: string | null;
  familia: string | null;
  subfamilia: string | null;
  precio_lista: string | number;
  moneda: string;
  activo: boolean;
}): Producto {
  const precioNum =
    typeof row.precio_lista === 'string' ? Number(row.precio_lista) : row.precio_lista;
  return ProductoSchema.parse({
    sku: row.sku,
    nombre: row.nombre,
    marca: row.marca,
    familia: row.familia,
    subfamilia: row.subfamilia,
    precioLista: precioNum,
    moneda: row.moneda,
    activo: row.activo,
  });
}

function filterFixtures(query: ProductoQuery): readonly Producto[] {
  return FIXTURE_PRODUCTOS.filter((p) => {
    if (query.marca !== undefined && p.marca !== query.marca) return false;
    if (query.familia !== undefined && p.familia !== query.familia) return false;
    if (query.activo !== undefined && p.activo !== query.activo) return false;
    if (query.q !== undefined) {
      const needle = query.q.toLowerCase();
      const hay = `${p.sku} ${p.nombre}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

export function createProductosRepository(deps: ProductosRepoDeps = {}) {
  const { db } = deps;

  return {
    async listProductos(rawQuery: unknown): Promise<ListProductosResult> {
      const query = ProductoQuerySchema.parse(rawQuery);

      if (!db) {
        const all = filterFixtures(query);
        const page = all.slice(query.offset, query.offset + query.limit);
        return { data: page, total: all.length };
      }

      let qb = db.selectFrom('productos').selectAll();
      let countQb = db.selectFrom('productos').select((eb) => eb.fn.countAll<number>().as('n'));

      if (query.marca !== undefined) {
        qb = qb.where('marca', '=', query.marca);
        countQb = countQb.where('marca', '=', query.marca);
      }
      if (query.familia !== undefined) {
        qb = qb.where('familia', '=', query.familia);
        countQb = countQb.where('familia', '=', query.familia);
      }
      if (query.activo !== undefined) {
        qb = qb.where('activo', '=', query.activo);
        countQb = countQb.where('activo', '=', query.activo);
      }
      if (query.q !== undefined) {
        const needle = `%${query.q}%`;
        qb = qb.where((eb) =>
          eb.or([eb('sku', 'ilike', needle), eb('nombre', 'ilike', needle)]),
        );
        countQb = countQb.where((eb) =>
          eb.or([eb('sku', 'ilike', needle), eb('nombre', 'ilike', needle)]),
        );
      }

      const rows = await qb
        .orderBy('sku', 'asc')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      const countRow = await countQb.executeTakeFirst();
      const total = Number(countRow?.n ?? 0);
      return { data: rows.map(rowToProducto), total };
    },

    async getBySku(sku: string): Promise<Producto | null> {
      if (typeof sku !== 'string' || !SKU_REGEX.test(sku)) {
        return null;
      }
      if (!db) {
        const found = FIXTURE_PRODUCTOS.find(
          (p) => p.sku.toUpperCase() === sku.toUpperCase(),
        );
        return found ?? null;
      }
      const row = await db
        .selectFrom('productos')
        .selectAll()
        .where('sku', '=', sku)
        .executeTakeFirst();
      return row ? rowToProducto(row) : null;
    },
  };
}

export type ProductosRepository = ReturnType<typeof createProductosRepository>;
