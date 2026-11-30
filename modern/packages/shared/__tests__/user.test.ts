import { describe, it, expect } from 'vitest';
import {
  UserSchema,
  UserRoleEnum,
  UserQuerySchema,
  UserCreateSchema,
  UserUpdateSchema,
  FIXTURE_USERS,
} from '../src/index.js';

/**
 * R14 §10 Bloque A — Tests unitarios Zod User.
 * Verifica invariantes de rol/vendorKey, formato email, lastLoginAt.
 */

describe('UserRoleEnum', () => {
  it('acepta los 4 roles del whitelist', () => {
    for (const role of ['admin', 'vendedor', 'reader', 'vde'] as const) {
      expect(UserRoleEnum.parse(role)).toBe(role);
    }
  });

  it('rechaza roles legacy no-mapeados', () => {
    for (const bad of ['viewer', 'interno', 'gerente', 'root', '']) {
      expect(UserRoleEnum.safeParse(bad).success).toBe(false);
    }
  });
});

describe('UserSchema', () => {
  it('parse(admin-valido) OK', () => {
    const parsed = UserSchema.parse({
      uid: 'uid-admin-1',
      email: 'admin1@example.test',
      displayName: 'Admin 1',
      role: 'admin',
      vendorKey: null,
      active: true,
      lastLoginAt: null,
    });
    expect(parsed.role).toBe('admin');
    expect(parsed.vendorKey).toBeNull();
  });

  it('parse(vendedor-valido) OK', () => {
    const parsed = UserSchema.parse({
      uid: 'uid-v-1',
      email: 'v1@example.test',
      displayName: 'V1',
      role: 'vendedor',
      vendorKey: 'vendedor-1',
      active: true,
      lastLoginAt: null,
    });
    expect(parsed.vendorKey).toBe('vendedor-1');
  });

  it('rechaza admin con vendorKey no-null', () => {
    const result = UserSchema.safeParse({
      uid: 'uid-admin-bad',
      email: 'x@example.test',
      displayName: 'X',
      role: 'admin',
      vendorKey: 'vendedor-1',
      active: true,
      lastLoginAt: null,
    });
    expect(result.success).toBe(false);
  });

  it('rechaza reader con vendorKey no-null', () => {
    const result = UserSchema.safeParse({
      uid: 'uid-reader-bad',
      email: null,
      displayName: null,
      role: 'reader',
      vendorKey: 'vendedor-1',
      active: true,
      lastLoginAt: null,
    });
    expect(result.success).toBe(false);
  });

  it('rechaza vendedor activo sin vendorKey', () => {
    const result = UserSchema.safeParse({
      uid: 'uid-v-bad',
      email: null,
      displayName: null,
      role: 'vendedor',
      vendorKey: null,
      active: true,
      lastLoginAt: null,
    });
    expect(result.success).toBe(false);
  });

  it('rechaza vde activo sin vendorKey', () => {
    const result = UserSchema.safeParse({
      uid: 'uid-vde-bad',
      email: null,
      displayName: null,
      role: 'vde',
      vendorKey: null,
      active: true,
      lastLoginAt: null,
    });
    expect(result.success).toBe(false);
  });

  it('acepta usuario inactivo con combinacion invalida (historia)', () => {
    const parsed = UserSchema.parse({
      uid: 'uid-baja',
      email: null,
      displayName: 'Baja',
      role: 'vendedor',
      vendorKey: null,
      active: false,
      lastLoginAt: null,
    });
    expect(parsed.active).toBe(false);
  });

  it('rechaza email mal formado', () => {
    const result = UserSchema.safeParse({
      uid: 'uid-1',
      email: 'no-arroba',
      displayName: 'X',
      role: 'reader',
      vendorKey: null,
      active: true,
      lastLoginAt: null,
    });
    expect(result.success).toBe(false);
  });

  it('acepta lastLoginAt ISO datetime', () => {
    const parsed = UserSchema.parse({
      uid: 'uid-1',
      email: 'x@example.test',
      displayName: 'X',
      role: 'reader',
      vendorKey: null,
      active: true,
      lastLoginAt: '2026-01-01T00:00:00.000Z',
    });
    expect(parsed.lastLoginAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('rechaza uid vacio o > 128 chars', () => {
    expect(UserSchema.safeParse({ uid: '', email: null, displayName: null, role: 'admin', vendorKey: null, active: true, lastLoginAt: null }).success).toBe(false);
    expect(
      UserSchema.safeParse({
        uid: 'x'.repeat(129),
        email: null,
        displayName: null,
        role: 'admin',
        vendorKey: null,
        active: true,
        lastLoginAt: null,
      }).success,
    ).toBe(false);
  });

  it('rechaza displayName vacio', () => {
    expect(
      UserSchema.safeParse({
        uid: 'uid-1',
        email: null,
        displayName: '',
        role: 'admin',
        vendorKey: null,
        active: true,
        lastLoginAt: null,
      }).success,
    ).toBe(false);
  });
});

describe('UserQuerySchema', () => {
  it('defaults limit=50 offset=0', () => {
    const parsed = UserQuerySchema.parse({});
    expect(parsed.limit).toBe(50);
    expect(parsed.offset).toBe(0);
  });

  it('coerces limit/offset desde string', () => {
    const parsed = UserQuerySchema.parse({ limit: '25', offset: '10' });
    expect(parsed.limit).toBe(25);
    expect(parsed.offset).toBe(10);
  });

  it('active true/false mapea a boolean', () => {
    expect(UserQuerySchema.parse({ active: 'true' }).active).toBe(true);
    expect(UserQuerySchema.parse({ active: 'false' }).active).toBe(false);
  });

  it('rechaza active invalido', () => {
    expect(UserQuerySchema.safeParse({ active: 'maybe' }).success).toBe(false);
  });

  it('rechaza limit > 200', () => {
    expect(UserQuerySchema.safeParse({ limit: '201' }).success).toBe(false);
  });
});

describe('UserCreateSchema', () => {
  it('rechaza payload con lastLoginAt (omit)', () => {
    const result = UserCreateSchema.safeParse({
      uid: 'u1',
      email: null,
      displayName: 'x',
      role: 'reader',
      vendorKey: null,
      active: true,
      lastLoginAt: '2026-01-01T00:00:00.000Z',
    });
    // omit no rechaza, solo lo ignora en strict=false; verificamos
    // que el output no tenga lastLoginAt.
    if (result.success) {
      expect('lastLoginAt' in result.data).toBe(false);
    } else {
      // strict mode tambien aceptable; verificar el shape.
      expect(result.error).toBeDefined();
    }
  });
});

describe('UserUpdateSchema', () => {
  it('acepta patch parcial solo active', () => {
    const parsed = UserUpdateSchema.parse({ active: false });
    expect(parsed.active).toBe(false);
    expect(parsed.role).toBeUndefined();
  });

  it('acepta patch vacio (no-op)', () => {
    const parsed = UserUpdateSchema.parse({});
    expect(Object.keys(parsed).length).toBe(0);
  });

  it('rechaza role invalido en patch', () => {
    expect(UserUpdateSchema.safeParse({ role: 'viewer' }).success).toBe(false);
  });
});

describe('FIXTURE_USERS', () => {
  it('todos pasan UserSchema', () => {
    for (const u of FIXTURE_USERS) {
      expect(() => UserSchema.parse(u)).not.toThrow();
    }
  });

  it('contiene al menos un admin y un vendedor activos', () => {
    const admin = FIXTURE_USERS.find((u) => u.role === 'admin' && u.active);
    const vendedor = FIXTURE_USERS.find((u) => u.role === 'vendedor' && u.active);
    expect(admin).toBeDefined();
    expect(vendedor).toBeDefined();
  });

  it('uids son unicos', () => {
    const uids = FIXTURE_USERS.map((u) => u.uid);
    expect(new Set(uids).size).toBe(uids.length);
  });
});
