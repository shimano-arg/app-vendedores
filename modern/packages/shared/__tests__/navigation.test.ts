import { describe, it, expect } from 'vitest';
import {
  NAV_ITEMS,
  NavItemSchema,
  filterNavForRole,
  navForAnonymous,
  FIXTURE_PERMISSIONS,
  resourcesVisibleToRole,
} from '../src/index.js';

describe('NAV_ITEMS', () => {
  it('todos cumplen NavItemSchema', () => {
    for (const item of NAV_ITEMS) {
      expect(() => NavItemSchema.parse(item)).not.toThrow();
    }
  });

  it('contiene Inicio con resource=null', () => {
    const home = NAV_ITEMS.find((i) => i.href === '/');
    expect(home).toBeDefined();
    expect(home?.resource).toBeNull();
  });

  it('contiene los recursos esperados en nav', () => {
    const resources = NAV_ITEMS.filter((i) => i.resource !== null).map((i) => i.resource);
    const uniq = new Set(resources);
    // R17 Frente B: catalog, productos, clientes, pedidos, vendedores, usuarios, permisos
    expect(uniq.size).toBe(7);
    expect(uniq.has('pedidos')).toBe(true);
  });

  it('hrefs son unicos', () => {
    const hrefs = NAV_ITEMS.map((i) => i.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });
});

describe('filterNavForRole', () => {
  it('admin ve todos los items', () => {
    const vis = resourcesVisibleToRole(FIXTURE_PERMISSIONS, 'admin');
    const items = filterNavForRole(NAV_ITEMS, vis);
    expect(items.length).toBe(NAV_ITEMS.length);
  });

  it('reader NO ve usuarios ni permisos', () => {
    const vis = resourcesVisibleToRole(FIXTURE_PERMISSIONS, 'reader');
    const items = filterNavForRole(NAV_ITEMS, vis);
    const resources = items.map((i) => i.resource);
    expect(resources).not.toContain('usuarios');
    expect(resources).not.toContain('permisos');
  });

  it('vendedor ve Inicio + catalog + productos + clientes + vendedores', () => {
    const vis = resourcesVisibleToRole(FIXTURE_PERMISSIONS, 'vendedor');
    const items = filterNavForRole(NAV_ITEMS, vis);
    const hrefs = items.map((i) => i.href);
    expect(hrefs).toContain('/');
    expect(hrefs).toContain('/catalog');
    expect(hrefs).toContain('/clientes');
    expect(hrefs).not.toContain('/usuarios');
    expect(hrefs).not.toContain('/permisos');
  });

  it('vde ve catalog + productos + clientes pero no vendedores', () => {
    const vis = resourcesVisibleToRole(FIXTURE_PERMISSIONS, 'vde');
    const items = filterNavForRole(NAV_ITEMS, vis);
    const hrefs = items.map((i) => i.href);
    expect(hrefs).toContain('/catalog');
    expect(hrefs).toContain('/clientes');
    expect(hrefs).not.toContain('/vendedor');
  });

  it('con set vacio deja solo items resource=null (Inicio + R15 Bloque C)', () => {
    // Inicio + /seguimiento + /notifications son resource=null post-R15 §9.
    const items = filterNavForRole(NAV_ITEMS, []);
    const hrefs = items.map((i) => i.href);
    expect(hrefs).toContain('/');
    expect(hrefs).toContain('/seguimiento');
    expect(hrefs).toContain('/notifications');
    for (const i of items) {
      expect(i.resource).toBeNull();
    }
  });
});

describe('navForAnonymous', () => {
  it('devuelve solo items con resource=null', () => {
    const items = navForAnonymous();
    expect(items.length).toBeGreaterThan(0);
    for (const i of items) {
      expect(i.resource).toBeNull();
    }
  });

  it('acepta items custom', () => {
    const custom = [
      { href: '/', label: 'Home', resource: null },
      { href: '/custom', label: 'Custom', resource: 'catalog' as const },
    ];
    const items = navForAnonymous(custom);
    expect(items.length).toBe(1);
    expect(items[0]?.href).toBe('/');
  });
});

describe('NavItemSchema regex', () => {
  it('rechaza hrefs sin / inicial', () => {
    expect(
      NavItemSchema.safeParse({ href: 'catalog', label: 'X', resource: 'catalog' }).success,
    ).toBe(false);
  });

  it('rechaza labels vacios', () => {
    expect(
      NavItemSchema.safeParse({ href: '/x', label: '', resource: null }).success,
    ).toBe(false);
  });

  it('acepta hrefs anidados', () => {
    expect(
      NavItemSchema.safeParse({ href: '/catalog/sub', label: 'Sub', resource: 'catalog' }).success,
    ).toBe(true);
  });
});
