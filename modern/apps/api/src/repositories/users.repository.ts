import type { Kysely } from 'kysely';
import type { Database } from '@shimano/db';
import {
  FIXTURE_USERS,
  UserSchema,
  UserQuerySchema,
  UserCreateSchema,
  UserUpdateSchema,
  type User,
  type UserQuery,
  type UserCreate,
  type UserUpdate,
} from '@shimano/shared';

/**
 * R14 §10 Bloque A — Repositorio de Usuarios.
 *
 * Patron:
 *   - Funciones puras sobre Kysely INJECTADO (optional).
 *   - Si no hay db, usa fixtures sinteticos (dev/test offline).
 *   - Queries parameterizadas via Kysely binds.
 *   - Validation en boundary: cada row recibida/entregada parsea por
 *     UserSchema antes de salir del repo.
 *
 * Reglas de autorizacion: NO van aca. Van en el route handler
 * (requireRole + assertVendorScope). El repo solo expone capacidades
 * y respeta la constraint SQL (users_vendor_key_matches_role).
 */

export interface UsersRepoDeps {
  readonly db?: Kysely<Database>;
}

export interface ListUsersResult {
  readonly data: readonly User[];
  readonly total: number;
}

function rowToUser(row: {
  uid: string;
  email: string | null;
  display_name: string | null;
  role: User['role'];
  vendor_key: string | null;
  active: boolean;
  last_login_at: Date | null;
}): User {
  return UserSchema.parse({
    uid: row.uid,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    vendorKey: row.vendor_key,
    active: row.active,
    lastLoginAt:
      row.last_login_at === null
        ? null
        : (row.last_login_at as Date).toISOString(),
  });
}

function filterFixtures(query: UserQuery): readonly User[] {
  return FIXTURE_USERS.filter((u) => {
    if (query.role !== undefined && u.role !== query.role) return false;
    if (query.vendorKey !== undefined && u.vendorKey !== query.vendorKey) return false;
    if (query.active !== undefined && u.active !== query.active) return false;
    if (query.q !== undefined) {
      const needle = query.q.toLowerCase();
      const hay = `${u.uid} ${u.email ?? ''} ${u.displayName ?? ''}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

export function createUsersRepository(deps: UsersRepoDeps = {}) {
  const { db } = deps;

  return {
    /**
     * Lista usuarios. En fixtures: filtro en memoria. En Postgres:
     * ILIKE + where chain.
     */
    async listUsers(rawQuery: unknown): Promise<ListUsersResult> {
      const query = UserQuerySchema.parse(rawQuery);

      if (!db) {
        const all = filterFixtures(query);
        const page = all.slice(query.offset, query.offset + query.limit);
        return { data: page, total: all.length };
      }

      let qb = db.selectFrom('users').selectAll();
      let countQb = db.selectFrom('users').select((eb) => eb.fn.countAll<number>().as('n'));

      if (query.role !== undefined) {
        qb = qb.where('role', '=', query.role);
        countQb = countQb.where('role', '=', query.role);
      }
      if (query.vendorKey !== undefined) {
        qb = qb.where('vendor_key', '=', query.vendorKey);
        countQb = countQb.where('vendor_key', '=', query.vendorKey);
      }
      if (query.active !== undefined) {
        qb = qb.where('active', '=', query.active);
        countQb = countQb.where('active', '=', query.active);
      }
      if (query.q !== undefined) {
        const needle = `%${query.q}%`;
        qb = qb.where((eb) =>
          eb.or([
            eb('uid', 'ilike', needle),
            eb('email', 'ilike', needle),
            eb('display_name', 'ilike', needle),
          ]),
        );
        countQb = countQb.where((eb) =>
          eb.or([
            eb('uid', 'ilike', needle),
            eb('email', 'ilike', needle),
            eb('display_name', 'ilike', needle),
          ]),
        );
      }

      const rows = await qb.orderBy('uid', 'asc').limit(query.limit).offset(query.offset).execute();
      const countRow = await countQb.executeTakeFirst();
      const total = Number(countRow?.n ?? 0);
      return {
        data: rows.map((r) =>
          rowToUser({
            ...r,
            last_login_at: r.last_login_at === null ? null : (r.last_login_at as unknown as Date),
          }),
        ),
        total,
      };
    },

    /**
     * Devuelve null si uid invalido o no encontrado (no lanza).
     */
    async getByUid(uid: string): Promise<User | null> {
      if (typeof uid !== 'string' || uid.length === 0 || uid.length > 128) return null;
      if (!db) {
        const found = FIXTURE_USERS.find((u) => u.uid === uid);
        return found ?? null;
      }
      const row = await db.selectFrom('users').selectAll().where('uid', '=', uid).executeTakeFirst();
      if (!row) return null;
      return rowToUser({
        ...row,
        last_login_at: row.last_login_at === null ? null : (row.last_login_at as unknown as Date),
      });
    },

    /**
     * Crea un usuario. Zod valida los invariantes de rol/vendorKey.
     * La constraint SQL users_vendor_key_matches_role es defense-in-depth.
     */
    async createUser(raw: unknown): Promise<User> {
      const payload = UserCreateSchema.parse(raw);
      if (!db) {
        // En fixtures: devolvemos el payload parseado, NO mutamos
        // FIXTURE_USERS (immutable readonly). Util para smoke-tests
        // del boundary Zod.
        return UserSchema.parse({ ...payload, lastLoginAt: null });
      }
      await db
        .insertInto('users')
        .values({
          uid: payload.uid,
          email: payload.email,
          display_name: payload.displayName,
          role: payload.role,
          vendor_key: payload.vendorKey,
          active: payload.active,
        })
        .execute();
      const row = await db
        .selectFrom('users')
        .selectAll()
        .where('uid', '=', payload.uid)
        .executeTakeFirstOrThrow();
      return rowToUser({
        ...row,
        last_login_at: row.last_login_at === null ? null : (row.last_login_at as unknown as Date),
      });
    },

    /**
     * Actualiza un usuario existente. Solo campos provistos. No
     * permite cambiar uid.
     *
     * Devuelve null si no encontrado. Zod valida el patch.
     */
    async updateUser(uid: string, raw: unknown): Promise<User | null> {
      if (typeof uid !== 'string' || uid.length === 0 || uid.length > 128) return null;
      const patch = UserUpdateSchema.parse(raw);

      if (!db) {
        const found = FIXTURE_USERS.find((u) => u.uid === uid);
        if (!found) return null;
        // Devolvemos un merge in-memory validado por UserSchema.
        const merged: User = UserSchema.parse({
          uid: found.uid,
          email: patch.email !== undefined ? patch.email : found.email,
          displayName:
            patch.displayName !== undefined ? patch.displayName : found.displayName,
          role: patch.role !== undefined ? patch.role : found.role,
          vendorKey: patch.vendorKey !== undefined ? patch.vendorKey : found.vendorKey,
          active: patch.active !== undefined ? patch.active : found.active,
          lastLoginAt: found.lastLoginAt,
        });
        return merged;
      }

      const update: Record<string, unknown> = {};
      if (patch.email !== undefined) update['email'] = patch.email;
      if (patch.displayName !== undefined) update['display_name'] = patch.displayName;
      if (patch.role !== undefined) update['role'] = patch.role;
      if (patch.vendorKey !== undefined) update['vendor_key'] = patch.vendorKey;
      if (patch.active !== undefined) update['active'] = patch.active;

      if (Object.keys(update).length === 0) {
        // No-op update: devolver el estado actual.
        const row = await db
          .selectFrom('users')
          .selectAll()
          .where('uid', '=', uid)
          .executeTakeFirst();
        if (!row) return null;
        return rowToUser({
          ...row,
          last_login_at: row.last_login_at === null ? null : (row.last_login_at as unknown as Date),
        });
      }

      const result = await db
        .updateTable('users')
        .set(update)
        .where('uid', '=', uid)
        .executeTakeFirst();
      if (!result || result.numUpdatedRows === 0n) return null;

      const row = await db
        .selectFrom('users')
        .selectAll()
        .where('uid', '=', uid)
        .executeTakeFirstOrThrow();
      return rowToUser({
        ...row,
        last_login_at: row.last_login_at === null ? null : (row.last_login_at as unknown as Date),
      });
    },

    /**
     * Soft delete: setea active=false. No borra fila para preservar
     * historial. Devuelve el usuario post-update o null si no existe.
     */
    async deactivateUser(uid: string): Promise<User | null> {
      return this.updateUser(uid, { active: false });
    },
  };
}

export type UsersRepository = ReturnType<typeof createUsersRepository>;
export type { User, UserCreate, UserUpdate };
