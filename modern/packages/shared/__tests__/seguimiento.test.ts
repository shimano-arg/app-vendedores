import { describe, it, expect } from 'vitest';
import {
  VisitSchema,
  VisitCreateInputSchema,
  VisitListQuerySchema,
  VisitListResponseSchema,
  VisitGpsSchema,
  VisitPhotoRefSchema,
  VisitInteractionTypeSchema,
  TaskSchema,
  TaskCreateInputSchema,
  TaskListQuerySchema,
  TaskListResponseSchema,
  TaskStateSchema,
  TaskPrioritySchema,
  AgendaItemSchema,
  AgendaQuerySchema,
  AgendaResponseSchema,
  FIXTURE_VISITS,
  FIXTURE_TASKS,
} from '../src/index';

describe('VisitSchema', () => {
  it('acepta las visitas sinteticas del fixture', () => {
    for (const v of FIXTURE_VISITS) {
      expect(VisitSchema.safeParse(v).success).toBe(true);
    }
  });

  it('rechaza fecha con formato invalido', () => {
    const base = { ...FIXTURE_VISITS[0]!, fecha: '15-11-2026' };
    expect(VisitSchema.safeParse(base).success).toBe(false);
  });

  it('rechaza interactionType fuera del enum', () => {
    const base = { ...FIXTURE_VISITS[0]!, interactionType: 'otro' as unknown as 'visita' };
    expect(VisitSchema.safeParse(base).success).toBe(false);
  });

  it('acepta visita sin gps (nullable)', () => {
    const v = { ...FIXTURE_VISITS[0]!, gps: null };
    expect(VisitSchema.safeParse(v).success).toBe(true);
  });

  it('rechaza comentario > 2000 chars', () => {
    const v = { ...FIXTURE_VISITS[0]!, comentario: 'x'.repeat(2001) };
    expect(VisitSchema.safeParse(v).success).toBe(false);
  });

  it('rechaza photos > 20 items', () => {
    const photo = {
      storagePath: 'visits/x.jpg',
      bucket: 'demo-bucket',
      mimeType: 'image/jpeg' as const,
      sizeBytes: 1024,
      capturedAt: null,
      sha256: null,
    };
    const v = { ...FIXTURE_VISITS[0]!, photos: Array(21).fill(photo) };
    expect(VisitSchema.safeParse(v).success).toBe(false);
  });
});

describe('VisitInteractionTypeSchema', () => {
  it('acepta visita y contacto', () => {
    expect(VisitInteractionTypeSchema.safeParse('visita').success).toBe(true);
    expect(VisitInteractionTypeSchema.safeParse('contacto').success).toBe(true);
  });
  it('rechaza otros valores', () => {
    expect(VisitInteractionTypeSchema.safeParse('quick').success).toBe(false);
    expect(VisitInteractionTypeSchema.safeParse('').success).toBe(false);
  });
});

describe('VisitGpsSchema', () => {
  it('acepta gps vacio (todo null)', () => {
    const parsed = VisitGpsSchema.safeParse({
      status: null, lat: null, lon: null, accuracyM: null,
      capturedAt: null, distanceM: null, refLat: null, refLon: null,
      refSource: null, error: null,
    });
    expect(parsed.success).toBe(true);
  });

  it('rechaza lat > 90', () => {
    const parsed = VisitGpsSchema.safeParse({
      status: 'ok', lat: 95, lon: 0, accuracyM: 10, capturedAt: null,
      distanceM: null, refLat: null, refLon: null, refSource: null, error: null,
    });
    expect(parsed.success).toBe(false);
  });

  it('rechaza lon < -180', () => {
    const parsed = VisitGpsSchema.safeParse({
      status: 'ok', lat: 0, lon: -181, accuracyM: 10, capturedAt: null,
      distanceM: null, refLat: null, refLon: null, refSource: null, error: null,
    });
    expect(parsed.success).toBe(false);
  });

  it('acepta status=denied/skipped-quick/error/unavailable', () => {
    const base = {
      lat: null, lon: null, accuracyM: null, capturedAt: null,
      distanceM: null, refLat: null, refLon: null, refSource: null, error: null,
    };
    for (const s of ['ok', 'denied', 'skipped-quick', 'error', 'unavailable'] as const) {
      expect(VisitGpsSchema.safeParse({ ...base, status: s }).success).toBe(true);
    }
  });
});

describe('VisitPhotoRefSchema', () => {
  it('acepta foto valida', () => {
    const parsed = VisitPhotoRefSchema.safeParse({
      storagePath: 'visits/2026/11/xyz.jpg',
      bucket: 'demo-bucket',
      mimeType: 'image/jpeg',
      sizeBytes: 1024 * 100,
      capturedAt: '2026-11-15T14:30:00.000Z',
      sha256: 'a'.repeat(64),
    });
    expect(parsed.success).toBe(true);
  });

  it('rechaza mimeType no permitido', () => {
    const parsed = VisitPhotoRefSchema.safeParse({
      storagePath: 'x', bucket: 'b', mimeType: 'application/pdf',
      sizeBytes: 100, capturedAt: null, sha256: null,
    });
    expect(parsed.success).toBe(false);
  });

  it('rechaza sizeBytes > 20MB', () => {
    const parsed = VisitPhotoRefSchema.safeParse({
      storagePath: 'x', bucket: 'b', mimeType: 'image/jpeg',
      sizeBytes: 21 * 1024 * 1024, capturedAt: null, sha256: null,
    });
    expect(parsed.success).toBe(false);
  });

  it('rechaza sha256 con largo != 64 hex', () => {
    const parsed = VisitPhotoRefSchema.safeParse({
      storagePath: 'x', bucket: 'b', mimeType: 'image/jpeg',
      sizeBytes: 100, capturedAt: null, sha256: 'abc',
    });
    expect(parsed.success).toBe(false);
  });
});

describe('VisitCreateInputSchema', () => {
  it('aplica defaults (photos [], gps null, formaContacto null)', () => {
    const parsed = VisitCreateInputSchema.safeParse({
      clienteId: 'cliente-a',
      vendedorId: 'vendedor-1',
      interactionType: 'visita',
      ownerUid: 'uid-1',
      createdByUid: 'uid-1',
      onBehalfOf: false,
      fecha: '2026-11-15',
      tienda: 'Tienda Demo',
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.photos).toEqual([]);
      expect(parsed.data.gps).toBeNull();
      expect(parsed.data.formaContacto).toBeNull();
      expect(parsed.data.provincia).toBeNull();
      expect(parsed.data.comentario).toBeNull();
    }
  });
});

describe('VisitListQuerySchema', () => {
  it('aplica defaults limit=50, offset=0', () => {
    const parsed = VisitListQuerySchema.safeParse({});
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.limit).toBe(50);
      expect(parsed.data.offset).toBe(0);
    }
  });

  it('coerce string a number para limit/offset', () => {
    const parsed = VisitListQuerySchema.safeParse({ limit: '20', offset: '5' });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.limit).toBe(20);
      expect(parsed.data.offset).toBe(5);
    }
  });

  it('rechaza limit > 200', () => {
    const parsed = VisitListQuerySchema.safeParse({ limit: 500 });
    expect(parsed.success).toBe(false);
  });
});

describe('VisitListResponseSchema', () => {
  it('valida shape con data + total + limit + offset', () => {
    const parsed = VisitListResponseSchema.safeParse({
      data: [FIXTURE_VISITS[0]],
      total: 1,
      limit: 10,
      offset: 0,
    });
    expect(parsed.success).toBe(true);
  });
});

describe('TaskSchema', () => {
  it('acepta las tasks sinteticas del fixture', () => {
    for (const t of FIXTURE_TASKS) {
      expect(TaskSchema.safeParse(t).success).toBe(true);
    }
  });

  it('rechaza state fuera del enum', () => {
    const t = { ...FIXTURE_TASKS[0]!, state: 'open' as unknown as 'pending' };
    expect(TaskSchema.safeParse(t).success).toBe(false);
  });

  it('rechaza priority fuera del enum', () => {
    const t = { ...FIXTURE_TASKS[0]!, priority: 'urgent' as unknown as 'high' };
    expect(TaskSchema.safeParse(t).success).toBe(false);
  });

  it('acepta dueDate null', () => {
    const t = { ...FIXTURE_TASKS[0]!, dueDate: null };
    expect(TaskSchema.safeParse(t).success).toBe(true);
  });

  it('rechaza title vacio', () => {
    const t = { ...FIXTURE_TASKS[0]!, title: '' };
    expect(TaskSchema.safeParse(t).success).toBe(false);
  });

  it('rechaza title > 256 chars', () => {
    const t = { ...FIXTURE_TASKS[0]!, title: 'x'.repeat(257) };
    expect(TaskSchema.safeParse(t).success).toBe(false);
  });
});

describe('TaskStateSchema / TaskPrioritySchema', () => {
  it('state acepta pending/in_progress/done/cancelled', () => {
    for (const s of ['pending', 'in_progress', 'done', 'cancelled'] as const) {
      expect(TaskStateSchema.safeParse(s).success).toBe(true);
    }
  });
  it('priority acepta low/normal/high', () => {
    for (const p of ['low', 'normal', 'high'] as const) {
      expect(TaskPrioritySchema.safeParse(p).success).toBe(true);
    }
  });
});

describe('TaskCreateInputSchema', () => {
  it('aplica defaults (state=pending, priority=normal, notes=null)', () => {
    const parsed = TaskCreateInputSchema.safeParse({
      vendedorId: 'vendedor-1',
      title: 'Hacer X',
      createdByUid: 'uid-1',
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.state).toBe('pending');
      expect(parsed.data.priority).toBe('normal');
      expect(parsed.data.notes).toBeNull();
      expect(parsed.data.clienteId).toBeNull();
      expect(parsed.data.visitId).toBeNull();
      expect(parsed.data.dueDate).toBeNull();
    }
  });
});

describe('TaskListQuerySchema', () => {
  it('coerce + defaults', () => {
    const parsed = TaskListQuerySchema.safeParse({ limit: '10' });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.limit).toBe(10);
      expect(parsed.data.offset).toBe(0);
    }
  });

  it('acepta state=done como filtro', () => {
    const parsed = TaskListQuerySchema.safeParse({ state: 'done' });
    expect(parsed.success).toBe(true);
  });
});

describe('TaskListResponseSchema', () => {
  it('valida shape completo', () => {
    const parsed = TaskListResponseSchema.safeParse({
      data: FIXTURE_TASKS,
      total: FIXTURE_TASKS.length,
      limit: 50,
      offset: 0,
    });
    expect(parsed.success).toBe(true);
  });
});

describe('AgendaItemSchema', () => {
  it('acepta item kind=visit con fecha', () => {
    const parsed = AgendaItemSchema.safeParse({
      kind: 'visit',
      id: 'visit-1',
      vendedorId: 'vendedor-1',
      clienteId: 'cliente-a',
      fecha: '2026-11-15',
      title: 'Tienda Demo Alpha',
      state: 'visita',
      priority: null,
    });
    expect(parsed.success).toBe(true);
  });

  it('acepta item kind=task con fecha=null (sin dueDate)', () => {
    const parsed = AgendaItemSchema.safeParse({
      kind: 'task',
      id: 'task-3',
      vendedorId: 'vendedor-2',
      clienteId: null,
      fecha: null,
      title: 'Revisar backorder',
      state: 'done',
      priority: 'low',
    });
    expect(parsed.success).toBe(true);
  });

  it('rechaza kind invalido', () => {
    const parsed = AgendaItemSchema.safeParse({
      kind: 'other' as unknown as 'visit',
      id: 'x', vendedorId: 'v', clienteId: null, fecha: null,
      title: 't', state: 's', priority: null,
    });
    expect(parsed.success).toBe(false);
  });
});

describe('AgendaQuerySchema', () => {
  it('exige from y to', () => {
    expect(AgendaQuerySchema.safeParse({ from: '2026-11-01' }).success).toBe(false);
    expect(AgendaQuerySchema.safeParse({ to: '2026-11-30' }).success).toBe(false);
    const ok = AgendaQuerySchema.safeParse({ from: '2026-11-01', to: '2026-11-30' });
    expect(ok.success).toBe(true);
  });
});

describe('AgendaResponseSchema', () => {
  it('valida shape con rangeFrom/rangeTo', () => {
    const parsed = AgendaResponseSchema.safeParse({
      data: [],
      rangeFrom: '2026-11-01',
      rangeTo: '2026-11-30',
    });
    expect(parsed.success).toBe(true);
  });
});

describe('Fixtures seguimiento invariantes', () => {
  it('fixtures con ids unicos', () => {
    const vids = new Set(FIXTURE_VISITS.map((v) => v.id));
    const tids = new Set(FIXTURE_TASKS.map((t) => t.id));
    expect(vids.size).toBe(FIXTURE_VISITS.length);
    expect(tids.size).toBe(FIXTURE_TASKS.length);
  });

  it('task completadas tienen completedAt no-null', () => {
    const done = FIXTURE_TASKS.filter((t) => t.state === 'done');
    for (const t of done) {
      expect(t.completedAt).not.toBeNull();
    }
  });

  it('task pending/in_progress no tienen completedAt', () => {
    const open = FIXTURE_TASKS.filter((t) => t.state === 'pending' || t.state === 'in_progress');
    for (const t of open) {
      expect(t.completedAt).toBeNull();
    }
  });
});
