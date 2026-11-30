import type { Kysely } from 'kysely';
import type { Database } from '@shimano/db';
import { FIXTURE_VENDEDORES, VendedorSchema, type Vendedor } from '@shimano/shared';

/**
 * Repositorio de Vendedores (R11 §10).
 *
 * Patron:
 * - Modo dual Kysely/fixtures.
 * - Queries parameterizadas.
 * - Zod en boundary (VendedorSchema.parse).
 *
 * Aislamiento por vendedor (R11 §10): cuando el caller NO es admin,
 * `listVendedores(viewerVendorKey)` debe filtrar a solo UNO. Esta regla
 * se enforce en los handlers via assertVendorScope + requireRole; aqui
 * el repo expone ambas variantes (listAll + getById) y es el route layer
 * quien elige cual llamar.
 */

export interface VendedoresRepoDeps {
  readonly db?: Kysely<Database>;
}

function rowToVendedor(row: {
  id: string;
  nombre: string;
  email: string | null;
  zona: string | null;
  activo: boolean;
}): Vendedor {
  return VendedorSchema.parse({
    id: row.id,
    nombre: row.nombre,
    email: row.email,
    zona: row.zona,
    activo: row.activo,
  });
}

export function createVendedoresRepository(deps: VendedoresRepoDeps = {}) {
  const { db } = deps;

  return {
    /**
     * Lista todos los vendedores activos (admin-only).
     * El route handler debe gatear con requireRole(['admin']).
     */
    async listAll(): Promise<readonly Vendedor[]> {
      if (!db) {
        return FIXTURE_VENDEDORES;
      }
      const rows = await db
        .selectFrom('vendedores')
        .selectAll()
        .orderBy('nombre', 'asc')
        .limit(500)
        .execute();
      return rows.map(rowToVendedor);
    },

    /**
     * Detalle por id. Para self-lookup (role=vendedor viendo su propio perfil)
     * o admin.
     */
    async getById(id: string): Promise<Vendedor | null> {
      if (typeof id !== 'string' || id.length === 0 || id.length > 64) {
        return null;
      }
      if (!db) {
        const found = FIXTURE_VENDEDORES.find((v) => v.id === id);
        return found ?? null;
      }
      const row = await db
        .selectFrom('vendedores')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      return row ? rowToVendedor(row) : null;
    },
  };
}

export type VendedoresRepository = ReturnType<typeof createVendedoresRepository>;
