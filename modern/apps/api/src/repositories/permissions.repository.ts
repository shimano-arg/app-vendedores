import type { Kysely } from 'kysely';
import type { Database } from '@shimano/db';
import {
  FIXTURE_PERMISSIONS,
  PermissionSchema,
  PermissionQuerySchema,
  type Permission,
  type PermissionQuery,
  type UserRole,
  type Resource,
} from '@shimano/shared';

/**
 * R14 §10 Bloque A — Repositorio de Permisos.
 *
 * Read-only en este bloque (el grid se siembra via migracion). La
 * edicion del grid se gatea con role=admin si/cuando se habilite en
 * bloques posteriores (fuera del scope del scaffold R14 §10).
 */

export interface PermissionsRepoDeps {
  readonly db?: Kysely<Database>;
}

export interface ListPermissionsResult {
  readonly data: readonly Permission[];
  readonly total: number;
}

function rowToPermission(row: {
  id: string;
  resource: Permission['resource'];
  action: Permission['action'];
  role: Permission['role'];
  vendor_scoped: boolean;
}): Permission {
  return PermissionSchema.parse({
    id: row.id,
    resource: row.resource,
    action: row.action,
    role: row.role,
    vendorScoped: row.vendor_scoped,
  });
}

function filterFixtures(query: PermissionQuery): readonly Permission[] {
  return FIXTURE_PERMISSIONS.filter((p) => {
    if (query.role !== undefined && p.role !== query.role) return false;
    if (query.resource !== undefined && p.resource !== query.resource) return false;
    if (query.action !== undefined && p.action !== query.action) return false;
    return true;
  });
}

export function createPermissionsRepository(deps: PermissionsRepoDeps = {}) {
  const { db } = deps;

  return {
    async listPermissions(rawQuery: unknown): Promise<ListPermissionsResult> {
      const query = PermissionQuerySchema.parse(rawQuery);

      if (!db) {
        const all = filterFixtures(query);
        const page = all.slice(query.offset, query.offset + query.limit);
        return { data: page, total: all.length };
      }

      let qb = db.selectFrom('permissions').selectAll();
      let countQb = db
        .selectFrom('permissions')
        .select((eb) => eb.fn.countAll<number>().as('n'));

      if (query.role !== undefined) {
        qb = qb.where('role', '=', query.role);
        countQb = countQb.where('role', '=', query.role);
      }
      if (query.resource !== undefined) {
        qb = qb.where('resource', '=', query.resource);
        countQb = countQb.where('resource', '=', query.resource);
      }
      if (query.action !== undefined) {
        qb = qb.where('action', '=', query.action);
        countQb = countQb.where('action', '=', query.action);
      }

      const rows = await qb
        .orderBy('resource', 'asc')
        .orderBy('action', 'asc')
        .orderBy('role', 'asc')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      const countRow = await countQb.executeTakeFirst();
      const total = Number(countRow?.n ?? 0);
      return { data: rows.map(rowToPermission), total };
    },

    /**
     * Resuelve capability: devuelve true si existe al menos una fila
     * (resource, action, role). No chequea vendor scope: eso es
     * responsabilidad del handler (assertVendorScope).
     */
    async hasPermission(
      role: UserRole,
      resource: Resource,
      action: Permission['action'],
    ): Promise<boolean> {
      if (!db) {
        return FIXTURE_PERMISSIONS.some(
          (p) => p.role === role && p.resource === resource && p.action === action,
        );
      }
      const row = await db
        .selectFrom('permissions')
        .select('id')
        .where('role', '=', role)
        .where('resource', '=', resource)
        .where('action', '=', action)
        .limit(1)
        .executeTakeFirst();
      return !!row;
    },

    /**
     * Lista los recursos "visibles" (action='read') para un rol. Util
     * para armar la nav en el front.
     */
    async resourcesVisibleToRole(role: UserRole): Promise<readonly Resource[]> {
      if (!db) {
        const set = new Set<Resource>();
        for (const p of FIXTURE_PERMISSIONS) {
          if (p.role === role && p.action === 'read') set.add(p.resource);
        }
        return [...set].sort();
      }
      const rows = await db
        .selectFrom('permissions')
        .select('resource')
        .where('role', '=', role)
        .where('action', '=', 'read')
        .execute();
      const set = new Set<Resource>();
      for (const r of rows) set.add(r.resource as Resource);
      return [...set].sort();
    },
  };
}

export type PermissionsRepository = ReturnType<typeof createPermissionsRepository>;
