import { describe, it, expect } from 'vitest';
import { createSeguimientoRepository } from '../src/repositories/seguimiento.repository';
import { FIXTURE_VISITS, FIXTURE_TASKS } from '@shimano/shared';

describe('createSeguimientoRepository.listVisits (fixtures)', () => {
  it('sin filtros devuelve todas', async () => {
    const repo = createSeguimientoRepository();
    const r = await repo.listVisits({});
    expect(r.total).toBe(FIXTURE_VISITS.length);
    expect(r.data.length).toBeLessThanOrEqual(50);
  });

  it('filtra por vendedorId', async () => {
    const repo = createSeguimientoRepository();
    const r = await repo.listVisits({ vendedorId: 'vendedor-1' });
    for (const v of r.data) {
      expect(v.vendedorId).toBe('vendedor-1');
    }
  });

  it('filtra por clienteId', async () => {
    const repo = createSeguimientoRepository();
    const r = await repo.listVisits({ clienteId: 'cliente-a' });
    for (const v of r.data) expect(v.clienteId).toBe('cliente-a');
  });

  it('filtra por interactionType=contacto', async () => {
    const repo = createSeguimientoRepository();
    const r = await repo.listVisits({ interactionType: 'contacto' });
    for (const v of r.data) expect(v.interactionType).toBe('contacto');
  });

  it('filtra por fechaFrom/fechaTo', async () => {
    const repo = createSeguimientoRepository();
    const r = await repo.listVisits({ fechaFrom: '2026-11-19', fechaTo: '2026-11-21' });
    for (const v of r.data) {
      expect(v.fecha >= '2026-11-19').toBe(true);
      expect(v.fecha <= '2026-11-21').toBe(true);
    }
  });

  it('paginacion limit=1 offset=0 vs offset=1 difieren', async () => {
    const repo = createSeguimientoRepository();
    const p0 = await repo.listVisits({ limit: 1, offset: 0 });
    const p1 = await repo.listVisits({ limit: 1, offset: 1 });
    if (p0.data.length === 1 && p1.data.length === 1) {
      expect(p0.data[0]!.id).not.toBe(p1.data[0]!.id);
    }
  });
});

describe('createSeguimientoRepository.getVisitById', () => {
  it('devuelve visit existente', async () => {
    const repo = createSeguimientoRepository();
    const v = await repo.getVisitById('visit-1');
    expect(v).not.toBeNull();
    expect(v?.id).toBe('visit-1');
  });

  it('devuelve null si no existe', async () => {
    const repo = createSeguimientoRepository();
    const v = await repo.getVisitById('visit-no-existe');
    expect(v).toBeNull();
  });

  it('rechaza id > 64 chars sin lanzar', async () => {
    const repo = createSeguimientoRepository();
    const v = await repo.getVisitById('x'.repeat(100));
    expect(v).toBeNull();
  });

  it('rechaza id vacio sin lanzar', async () => {
    const repo = createSeguimientoRepository();
    const v = await repo.getVisitById('');
    expect(v).toBeNull();
  });
});

describe('createSeguimientoRepository.createVisit', () => {
  it('crea visita y aparece en listVisits', async () => {
    const repo = createSeguimientoRepository();
    const before = await repo.listVisits({});
    const created = await repo.createVisit({
      clienteId: 'cliente-a',
      vendedorId: 'vendedor-1',
      interactionType: 'visita',
      ownerUid: 'uid-user-vendedor-1',
      createdByUid: 'uid-user-vendedor-1',
      onBehalfOf: false,
      fecha: '2026-11-29',
      tienda: 'Tienda Nueva Test',
    });
    expect(created.id).toBeDefined();
    expect(created.photos).toEqual([]);
    expect(created.gps).toBeNull();
    const after = await repo.listVisits({});
    expect(after.total).toBe(before.total + 1);
  });

  it('rechaza input invalido (fecha mal formateada)', async () => {
    const repo = createSeguimientoRepository();
    await expect(
      repo.createVisit({
        clienteId: 'cliente-a',
        vendedorId: 'vendedor-1',
        interactionType: 'visita',
        ownerUid: 'uid-1',
        createdByUid: 'uid-1',
        onBehalfOf: false,
        fecha: '29-11-2026',
        tienda: 'X',
      }),
    ).rejects.toThrow();
  });
});

describe('createSeguimientoRepository.listTasks (fixtures)', () => {
  it('sin filtros devuelve todas', async () => {
    const repo = createSeguimientoRepository();
    const r = await repo.listTasks({});
    expect(r.total).toBe(FIXTURE_TASKS.length);
  });

  it('filtra por vendedorId', async () => {
    const repo = createSeguimientoRepository();
    const r = await repo.listTasks({ vendedorId: 'vendedor-1' });
    for (const t of r.data) expect(t.vendedorId).toBe('vendedor-1');
  });

  it('filtra por state=done', async () => {
    const repo = createSeguimientoRepository();
    const r = await repo.listTasks({ state: 'done' });
    for (const t of r.data) expect(t.state).toBe('done');
  });

  it('filtra por priority=high', async () => {
    const repo = createSeguimientoRepository();
    const r = await repo.listTasks({ priority: 'high' });
    for (const t of r.data) expect(t.priority).toBe('high');
  });

  it('dueBefore excluye tasks sin dueDate', async () => {
    const repo = createSeguimientoRepository();
    const r = await repo.listTasks({ dueBefore: '2026-11-30' });
    for (const t of r.data) {
      expect(t.dueDate).not.toBeNull();
      expect(t.dueDate!).toBeTruthy();
      expect(t.dueDate! < '2026-11-30').toBe(true);
    }
  });
});

describe('createSeguimientoRepository.getTaskById', () => {
  it('devuelve task existente', async () => {
    const repo = createSeguimientoRepository();
    const t = await repo.getTaskById('task-1');
    expect(t).not.toBeNull();
    expect(t?.id).toBe('task-1');
  });

  it('devuelve null si no existe', async () => {
    const repo = createSeguimientoRepository();
    expect(await repo.getTaskById('task-xxx')).toBeNull();
  });
});

describe('createSeguimientoRepository.createTask', () => {
  it('crea task con defaults y aparece en listTasks', async () => {
    const repo = createSeguimientoRepository();
    const before = await repo.listTasks({});
    const t = await repo.createTask({
      vendedorId: 'vendedor-1',
      title: 'Test task nueva',
      createdByUid: 'uid-user-vendedor-1',
    });
    expect(t.state).toBe('pending');
    expect(t.priority).toBe('normal');
    expect(t.completedAt).toBeNull();
    const after = await repo.listTasks({});
    expect(after.total).toBe(before.total + 1);
  });

  it('crea task con state=done -> completedAt no-null', async () => {
    const repo = createSeguimientoRepository();
    const t = await repo.createTask({
      vendedorId: 'vendedor-1',
      title: 'Test done',
      state: 'done',
      createdByUid: 'uid-1',
    });
    expect(t.state).toBe('done');
    expect(t.completedAt).not.toBeNull();
  });
});

describe('createSeguimientoRepository.getAgenda', () => {
  it('rango vacio devuelve data=[]', async () => {
    const repo = createSeguimientoRepository();
    const r = await repo.getAgenda({ from: '2030-01-01', to: '2030-01-31' });
    expect(r.data).toHaveLength(0);
  });

  it('rango que cubre fixtures devuelve items ordenados por fecha asc', async () => {
    const repo = createSeguimientoRepository();
    const r = await repo.getAgenda({ from: '2026-11-01', to: '2026-12-31' });
    expect(r.data.length).toBeGreaterThan(0);
    for (let i = 1; i < r.data.length; i++) {
      const prev = r.data[i - 1]!.fecha ?? '';
      const curr = r.data[i]!.fecha ?? '';
      expect(prev <= curr).toBe(true);
    }
  });

  it('mezcla kind=visit y kind=task', async () => {
    const repo = createSeguimientoRepository();
    const r = await repo.getAgenda({ from: '2026-11-01', to: '2026-12-31' });
    const kinds = new Set(r.data.map((i) => i.kind));
    expect(kinds.has('visit')).toBe(true);
    expect(kinds.has('task')).toBe(true);
  });

  it('filtra por vendedorId', async () => {
    const repo = createSeguimientoRepository();
    const r = await repo.getAgenda({ vendedorId: 'vendedor-1', from: '2026-11-01', to: '2026-12-31' });
    for (const i of r.data) expect(i.vendedorId).toBe('vendedor-1');
  });

  it('from > to devuelve data=[]', async () => {
    const repo = createSeguimientoRepository();
    const r = await repo.getAgenda({ from: '2026-12-01', to: '2026-11-01' });
    expect(r.data).toHaveLength(0);
  });

  it('rechaza query sin from/to', async () => {
    const repo = createSeguimientoRepository();
    await expect(repo.getAgenda({ from: '2026-11-01' })).rejects.toThrow();
  });
});
