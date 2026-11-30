import { describe, it, expect } from 'vitest';
import { createPermissionsRepository } from '../src/repositories/permissions.repository';

describe('PermissionsRepository (fixtures)', () => {
  it('listPermissions devuelve el grid completo', async () => {
    const repo = createPermissionsRepository({});
    const r = await repo.listPermissions({});
    expect(r.total).toBeGreaterThanOrEqual(30);
  });

  it('listPermissions filtra por role=admin tiene access full', async () => {
    const repo = createPermissionsRepository({});
    const r = await repo.listPermissions({ role: 'admin' });
    expect(r.total).toBeGreaterThanOrEqual(26);
    for (const p of r.data) {
      expect(p.role).toBe('admin');
    }
  });

  it('listPermissions filtra por resource=clientes', async () => {
    const repo = createPermissionsRepository({});
    const r = await repo.listPermissions({ resource: 'clientes' });
    for (const p of r.data) {
      expect(p.resource).toBe('clientes');
    }
  });

  it('listPermissions filtra por action=delete (solo admin)', async () => {
    const repo = createPermissionsRepository({});
    const r = await repo.listPermissions({ action: 'delete' });
    for (const p of r.data) {
      expect(p.action).toBe('delete');
      expect(p.role).toBe('admin');
    }
  });

  it('hasPermission admin + usuarios + delete', async () => {
    const repo = createPermissionsRepository({});
    expect(await repo.hasPermission('admin', 'usuarios', 'delete')).toBe(true);
  });

  it('hasPermission reader + usuarios + read -> false', async () => {
    const repo = createPermissionsRepository({});
    expect(await repo.hasPermission('reader', 'usuarios', 'read')).toBe(false);
  });

  it('hasPermission vendedor + clientes + update -> true', async () => {
    const repo = createPermissionsRepository({});
    expect(await repo.hasPermission('vendedor', 'clientes', 'update')).toBe(true);
  });

  it('hasPermission vde + clientes + update -> false', async () => {
    const repo = createPermissionsRepository({});
    expect(await repo.hasPermission('vde', 'clientes', 'update')).toBe(false);
  });

  it('resourcesVisibleToRole admin -> 7', async () => {
    const repo = createPermissionsRepository({});
    const r = await repo.resourcesVisibleToRole('admin');
    expect(r.length).toBe(7);
  });

  it('resourcesVisibleToRole reader -> no usuarios', async () => {
    const repo = createPermissionsRepository({});
    const r = await repo.resourcesVisibleToRole('reader');
    expect(r).not.toContain('usuarios');
    expect(r).not.toContain('permisos');
  });
});
