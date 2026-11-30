import { describe, it, expect } from 'vitest';
import { createUsersRepository } from '../src/repositories/users.repository';

/**
 * R14 §10 Bloque A — Tests unitarios de UsersRepository en modo fixtures.
 */

describe('UsersRepository (fixtures)', () => {
  it('listUsers sin filtros devuelve todos los fixtures', async () => {
    const repo = createUsersRepository({});
    const r = await repo.listUsers({});
    expect(r.total).toBeGreaterThanOrEqual(6);
    expect(r.data.length).toBe(r.total);
  });

  it('listUsers filtra por role', async () => {
    const repo = createUsersRepository({});
    const r = await repo.listUsers({ role: 'admin' });
    for (const u of r.data) {
      expect(u.role).toBe('admin');
    }
  });

  it('listUsers filtra por vendorKey', async () => {
    const repo = createUsersRepository({});
    const r = await repo.listUsers({ vendorKey: 'vendedor-1' });
    for (const u of r.data) {
      expect(u.vendorKey).toBe('vendedor-1');
    }
  });

  it('listUsers filtra por active=false (incluye bajas)', async () => {
    const repo = createUsersRepository({});
    const r = await repo.listUsers({ active: 'false' });
    for (const u of r.data) {
      expect(u.active).toBe(false);
    }
    expect(r.total).toBeGreaterThanOrEqual(1);
  });

  it('listUsers busqueda por q matchea displayName', async () => {
    const repo = createUsersRepository({});
    const r = await repo.listUsers({ q: 'Admin' });
    expect(r.total).toBeGreaterThanOrEqual(1);
    const found = r.data.some((u) => u.displayName?.includes('Admin'));
    expect(found).toBe(true);
  });

  it('listUsers pagination limit=2 offset=1', async () => {
    const repo = createUsersRepository({});
    const r = await repo.listUsers({ limit: '2', offset: '1' });
    expect(r.data.length).toBeLessThanOrEqual(2);
  });

  it('getByUid existente devuelve el usuario', async () => {
    const repo = createUsersRepository({});
    const u = await repo.getByUid('uid-admin-1');
    expect(u).not.toBeNull();
    expect(u?.role).toBe('admin');
  });

  it('getByUid inexistente devuelve null', async () => {
    const repo = createUsersRepository({});
    const u = await repo.getByUid('uid-ghost');
    expect(u).toBeNull();
  });

  it('getByUid con uid invalido devuelve null (no lanza)', async () => {
    const repo = createUsersRepository({});
    expect(await repo.getByUid('')).toBeNull();
    expect(await repo.getByUid('x'.repeat(129))).toBeNull();
  });

  it('createUser rechaza admin con vendorKey', async () => {
    const repo = createUsersRepository({});
    await expect(
      repo.createUser({
        uid: 'uid-new',
        email: null,
        displayName: 'X',
        role: 'admin',
        vendorKey: 'vendedor-1',
        active: true,
      }),
    ).rejects.toThrow();
  });

  it('createUser rechaza vendedor sin vendorKey', async () => {
    const repo = createUsersRepository({});
    await expect(
      repo.createUser({
        uid: 'uid-new',
        email: null,
        displayName: 'X',
        role: 'vendedor',
        vendorKey: null,
        active: true,
      }),
    ).rejects.toThrow();
  });

  it('createUser acepta payload valido (fixture-mode: retorna parseado)', async () => {
    const repo = createUsersRepository({});
    const u = await repo.createUser({
      uid: 'uid-new-reader',
      email: 'reader-new@example.test',
      displayName: 'Reader Nuevo',
      role: 'reader',
      vendorKey: null,
      active: true,
    });
    expect(u.uid).toBe('uid-new-reader');
    expect(u.lastLoginAt).toBeNull();
  });

  it('updateUser cambia displayName', async () => {
    const repo = createUsersRepository({});
    const updated = await repo.updateUser('uid-admin-1', { displayName: 'Admin Renombrado' });
    expect(updated?.displayName).toBe('Admin Renombrado');
  });

  it('updateUser desactiva usuario', async () => {
    const repo = createUsersRepository({});
    const updated = await repo.updateUser('uid-reader-1', { active: false });
    expect(updated?.active).toBe(false);
  });

  it('updateUser rechaza cambio de role que rompe invariante (admin+vendorKey)', async () => {
    const repo = createUsersRepository({});
    await expect(
      repo.updateUser('uid-admin-1', { vendorKey: 'vendedor-1' }),
    ).rejects.toThrow();
  });

  it('updateUser con uid inexistente devuelve null', async () => {
    const repo = createUsersRepository({});
    const u = await repo.updateUser('uid-ghost', { active: false });
    expect(u).toBeNull();
  });

  it('updateUser con patch vacio devuelve el usuario sin cambios', async () => {
    const repo = createUsersRepository({});
    const u = await repo.updateUser('uid-admin-1', {});
    expect(u?.uid).toBe('uid-admin-1');
  });

  it('deactivateUser setea active=false', async () => {
    const repo = createUsersRepository({});
    const u = await repo.deactivateUser('uid-reader-1');
    expect(u?.active).toBe(false);
  });

  it('deactivateUser con uid inexistente devuelve null', async () => {
    const repo = createUsersRepository({});
    const u = await repo.deactivateUser('uid-ghost');
    expect(u).toBeNull();
  });
});
