import { describe, it, expect } from 'vitest';
import {
  PermissionSchema,
  PermissionQuerySchema,
  ResourceEnum,
  ActionEnum,
  FIXTURE_PERMISSIONS,
  roleHasPermission,
  resourcesVisibleToRole,
} from '../src/index.js';

describe('ResourceEnum / ActionEnum', () => {
  it('ResourceEnum acepta los 7 recursos', () => {
    for (const r of ['catalog', 'productos', 'clientes', 'vendedores', 'usuarios', 'permisos', 'pedidos'] as const) {
      expect(ResourceEnum.parse(r)).toBe(r);
    }
  });

  it('ActionEnum acepta las 4 acciones CRUD', () => {
    for (const a of ['read', 'create', 'update', 'delete'] as const) {
      expect(ActionEnum.parse(a)).toBe(a);
    }
  });

  it('rechaza resource desconocido', () => {
    expect(ResourceEnum.safeParse('facturas').success).toBe(false);
  });
});

describe('PermissionSchema', () => {
  it('parse valido', () => {
    const p = PermissionSchema.parse({
      id: 'perm-1',
      resource: 'clientes',
      action: 'read',
      role: 'vendedor',
      vendorScoped: true,
    });
    expect(p.vendorScoped).toBe(true);
  });

  it('rechaza id vacio', () => {
    expect(
      PermissionSchema.safeParse({
        id: '',
        resource: 'clientes',
        action: 'read',
        role: 'vendedor',
        vendorScoped: true,
      }).success,
    ).toBe(false);
  });
});

describe('PermissionQuerySchema', () => {
  it('default limit=100', () => {
    const q = PermissionQuerySchema.parse({});
    expect(q.limit).toBe(100);
  });

  it('rechaza limit > 200', () => {
    expect(PermissionQuerySchema.safeParse({ limit: '300' }).success).toBe(false);
  });
});

describe('FIXTURE_PERMISSIONS', () => {
  it('todas parsean PermissionSchema', () => {
    for (const p of FIXTURE_PERMISSIONS) {
      expect(() => PermissionSchema.parse(p)).not.toThrow();
    }
  });

  it('admin tiene permiso en todos los recursos para read', () => {
    for (const r of ['catalog', 'productos', 'clientes', 'vendedores', 'usuarios', 'permisos', 'pedidos'] as const) {
      expect(roleHasPermission(FIXTURE_PERMISSIONS, 'admin', r, 'read')).toBe(true);
    }
  });

  it('reader NO tiene usuarios ni permisos', () => {
    expect(roleHasPermission(FIXTURE_PERMISSIONS, 'reader', 'usuarios', 'read')).toBe(false);
    expect(roleHasPermission(FIXTURE_PERMISSIONS, 'reader', 'permisos', 'read')).toBe(false);
  });

  it('reader puede leer catalog/productos/clientes/vendedores/pedidos', () => {
    for (const r of ['catalog', 'productos', 'clientes', 'vendedores', 'pedidos'] as const) {
      expect(roleHasPermission(FIXTURE_PERMISSIONS, 'reader', r, 'read')).toBe(true);
    }
  });

  it('vendedor puede update clientes pero no admin-only create vendedores', () => {
    expect(roleHasPermission(FIXTURE_PERMISSIONS, 'vendedor', 'clientes', 'update')).toBe(true);
    expect(roleHasPermission(FIXTURE_PERMISSIONS, 'vendedor', 'vendedores', 'create')).toBe(false);
  });

  it('vde puede crear clientes y pedidos pero no update de clientes', () => {
    expect(roleHasPermission(FIXTURE_PERMISSIONS, 'vde', 'clientes', 'create')).toBe(true);
    expect(roleHasPermission(FIXTURE_PERMISSIONS, 'vde', 'pedidos', 'create')).toBe(true);
    expect(roleHasPermission(FIXTURE_PERMISSIONS, 'vde', 'clientes', 'update')).toBe(false);
  });

  it('ningun rol excepto admin puede delete', () => {
    for (const role of ['reader', 'vendedor', 'vde'] as const) {
      for (const r of ['catalog', 'productos', 'clientes', 'vendedores', 'usuarios', 'pedidos'] as const) {
        expect(roleHasPermission(FIXTURE_PERMISSIONS, role, r, 'delete')).toBe(false);
      }
    }
  });
});

describe('resourcesVisibleToRole', () => {
  it('admin ve los 7 recursos', () => {
    const vis = resourcesVisibleToRole(FIXTURE_PERMISSIONS, 'admin');
    expect(new Set(vis).size).toBe(7);
  });

  it('reader ve 5 recursos (sin usuarios/permisos)', () => {
    const vis = resourcesVisibleToRole(FIXTURE_PERMISSIONS, 'reader');
    expect(vis).toContain('catalog');
    expect(vis).toContain('productos');
    expect(vis).toContain('clientes');
    expect(vis).toContain('vendedores');
    expect(vis).toContain('pedidos');
    expect(vis).not.toContain('usuarios');
    expect(vis).not.toContain('permisos');
  });

  it('vendedor ve los recursos comerciales', () => {
    const vis = resourcesVisibleToRole(FIXTURE_PERMISSIONS, 'vendedor');
    expect(vis).toContain('catalog');
    expect(vis).toContain('clientes');
    expect(vis).toContain('pedidos');
    expect(vis).not.toContain('usuarios');
  });

  it('vde no ve vendedores en nav', () => {
    const vis = resourcesVisibleToRole(FIXTURE_PERMISSIONS, 'vde');
    expect(vis).not.toContain('vendedores');
    expect(vis).toContain('clientes');
  });

  it('resultado es array ordenado', () => {
    const vis = resourcesVisibleToRole(FIXTURE_PERMISSIONS, 'admin');
    const sorted = [...vis].sort();
    expect(vis).toEqual(sorted);
  });
});
