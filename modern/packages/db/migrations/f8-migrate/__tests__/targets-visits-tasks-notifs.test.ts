/**
 * Unit tests para targets, visits (F.9 shape), tasks, notifications.
 */

import { describe, it, expect } from 'vitest';
import { transformTargets, transformTargetAltas } from '../src/collections/targets.js';
import { transformVisits } from '../src/collections/visits.js';
import { transformTasks } from '../src/collections/tasks.js';
import { transformNotifications } from '../src/collections/notifications.js';
import { QuarantineBucket } from '../src/quarantine.js';

const VENDS = new Set(['VEND-SIM-01', 'VEND-SIM-02']);
const CLIS = new Set(['CLI-01', 'CLI-02']);

describe('targets transformer', () => {
  it('preserva target de visitas con monto monetario cero', () => {
    const q = new QuarantineBucket();
    const r = transformTargets(
      [
        {
          legacyDocId: 'd-visitas',
          vendorKey: 'VEND-SIM-01',
          year: 2026,
          month: 11,
          targetArs: 0,
          targetReel: null,
          targetCanas: null,
          targetLineas: null,
          targetVisitas: 20,
          updatedAt: '2026-12-01T00:00:00Z',
        },
      ],
      { vendedoresById: VENDS },
      q,
      'run-visitas-zero',
      'fixtures',
    );

    expect(r.rows).toEqual([
      expect.objectContaining({
        vendedor_id: 'VEND-SIM-01',
        target_ars: 0,
        target_reel: null,
        target_canas: null,
        target_lineas: null,
        target_visitas: 20,
      }),
    ]);
  });

  it('F.2 orphan vendedor va a quarantine', () => {
    const q = new QuarantineBucket();
    const r = transformTargets(
      [
        { legacyDocId: 'd1', vendorKey: 'VEND-SIM-01', year: 2026, month: 10, targetArs: 1000 },
        { legacyDocId: 'd2', vendorKey: 'VEND-NOPE', year: 2026, month: 10, targetArs: 500 },
      ],
      { vendedoresById: VENDS },
      q,
      'run-1',
      'fixtures',
    );
    expect(r.rows.length).toBe(1);
    expect(q.countByEntity('targets')).toBe(1);
    expect(q.all[0]!.reasonCode).toBe('fk_vendedor_missing');
  });

  it('F.1 target_altas dedup internals: altaIds unique', () => {
    const q = new QuarantineBucket();
    const r = transformTargetAltas(
      [
        {
          legacyDocId: 'a1',
          vendorKey: 'VEND-SIM-01',
          year: 2026,
          month: 10,
          altaIds: ['X', 'Y', 'X'],
        },
      ],
      { vendedoresById: VENDS },
      q,
      'run-1',
      'fixtures',
    );
    expect(r.rows[0]!.alta_ids).toEqual(['X', 'Y']);
  });
});

describe('visits transformer (F.9 shape real: photos[] embedded vs ausente)', () => {
  it('visits con photos[] embedded migra bien', () => {
    const q = new QuarantineBucket();
    const r = transformVisits(
      [
        {
          id: 'V-1',
          clienteId: 'CLI-01',
          vendorKey: 'VEND-SIM-01',
          interactionType: 'visita',
          ownerUid: 'u1',
          createdByUid: 'u1',
          onBehalfOf: false,
          fecha: '2026-11-20',
          tienda: 'T1',
          photos: [
            { storagePath: 'p/1.jpg', bucket: 'b', mimeType: 'image/jpeg', sizeBytes: 100 },
          ],
        },
      ],
      { clientesById: CLIS, vendedoresById: VENDS },
      q,
      'run-1',
      'fixtures',
      () => '00000000-0000-4000-8000-000000000001',
    );
    expect(r.visits.length).toBe(1);
    expect(r.photos.length).toBe(1);
  });

  it('visits sin photos (subcoleccion no leida) migra con 0 fotos', () => {
    const q = new QuarantineBucket();
    const r = transformVisits(
      [
        {
          id: 'V-2',
          clienteId: 'CLI-01',
          vendorKey: 'VEND-SIM-01',
          interactionType: 'visita',
          ownerUid: 'u1',
          createdByUid: 'u1',
          onBehalfOf: false,
          fecha: '2026-11-20',
          tienda: 'T2',
        },
      ],
      { clientesById: CLIS, vendedoresById: VENDS },
      q,
      'run-1',
      'fixtures',
      () => '00000000-0000-4000-8000-000000000002',
    );
    expect(r.visits.length).toBe(1);
    expect(r.photos.length).toBe(0);
  });

  it('F.2 cliente huerfano va a quarantine', () => {
    const q = new QuarantineBucket();
    const r = transformVisits(
      [
        {
          id: 'V-3',
          clienteId: 'CLI-NOPE',
          vendorKey: 'VEND-SIM-01',
          interactionType: 'visita',
          ownerUid: 'u1',
          createdByUid: 'u1',
          onBehalfOf: false,
          fecha: '2026-11-20',
          tienda: 'T3',
        },
      ],
      { clientesById: CLIS, vendedoresById: VENDS },
      q,
      'run-1',
      'fixtures',
      () => '00000000-0000-4000-8000-000000000003',
    );
    expect(r.visits.length).toBe(0);
    expect(q.all[0]!.reasonCode).toBe('fk_cliente_missing');
  });
});

describe('tasks transformer', () => {
  it('visitId matchea legacy -> UUID resuelto', () => {
    const q = new QuarantineBucket();
    const legacyToUuid = new Map([['V-1', 'uuid-visit-01']]);
    const r = transformTasks(
      [
        {
          id: 'T-1',
          vendorKey: 'VEND-SIM-01',
          visitId: 'V-1',
          title: 'Follow',
          state: 'pending',
          priority: 'high',
          createdByUid: 'u1',
        },
      ],
      { clientesById: CLIS, vendedoresById: VENDS, visitLegacyToUuid: legacyToUuid },
      q,
      'run-1',
      'fixtures',
      () => '00000000-0000-4000-8000-000000000020',
    );
    expect(r.rows[0]!.visit_id).toBe('uuid-visit-01');
  });

  it('visitId sin match -> NULL + quarantine warning', () => {
    const q = new QuarantineBucket();
    const r = transformTasks(
      [
        {
          id: 'T-2',
          vendorKey: 'VEND-SIM-01',
          visitId: 'V-NOPE',
          title: 'Follow',
          state: 'pending',
          priority: 'normal',
          createdByUid: 'u1',
        },
      ],
      { clientesById: CLIS, vendedoresById: VENDS, visitLegacyToUuid: new Map() },
      q,
      'run-1',
      'fixtures',
      () => '00000000-0000-4000-8000-000000000021',
    );
    expect(r.rows[0]!.visit_id).toBeNull();
    expect(q.countByReason('fk_visit_missing')).toBe(1);
  });

  it('state=done sin completedAt rechazado por consistencia', () => {
    const q = new QuarantineBucket();
    const r = transformTasks(
      [
        {
          id: 'T-3',
          vendorKey: 'VEND-SIM-01',
          title: 'x',
          state: 'done',
          priority: 'normal',
          createdByUid: 'u1',
        },
      ],
      { clientesById: CLIS, vendedoresById: VENDS, visitLegacyToUuid: new Map() },
      q,
      'run-1',
      'fixtures',
      () => '00000000-0000-4000-8000-000000000022',
    );
    expect(r.rows.length).toBe(0);
    expect(q.countByReason('unknown_shape')).toBe(1);
  });
});

describe('notifications transformer', () => {
  it('F.1 dedupe por (target_uid, idempotency_key): gana updatedAt', () => {
    const q = new QuarantineBucket();
    const r = transformNotifications(
      [
        {
          id: 'N-OLD',
          idempotencyKey: 'k1',
          type: 'waitlist_new',
          channel: 'email',
          targetUid: 'u1',
          fromUid: 'admin',
          title: 'old',
          state: 'queued',
          attempts: 0,
          updatedAt: '2026-11-01T00:00:00Z',
        },
        {
          id: 'N-NEW',
          idempotencyKey: 'k1',
          type: 'waitlist_new',
          channel: 'email',
          targetUid: 'u1',
          fromUid: 'admin',
          title: 'new',
          state: 'queued',
          attempts: 0,
          updatedAt: '2026-11-15T00:00:00Z',
        },
      ],
      q,
      'run-1',
      'fixtures',
      () => '00000000-0000-4000-8000-000000000030',
    );
    expect(r.rows.length).toBe(1);
    expect(r.rows[0]!.legacy_firestore_id).toBe('N-NEW');
    expect(q.countByReason('dup_natural_key')).toBe(1);
  });

  it('state=sent sin sent_at inconsistente va a quarantine', () => {
    const q = new QuarantineBucket();
    const r = transformNotifications(
      [
        {
          id: 'N-BAD',
          idempotencyKey: 'k2',
          type: 'generic',
          channel: 'email',
          targetUid: 'u1',
          fromUid: 'admin',
          title: 't',
          state: 'sent',
          attempts: 0,
          updatedAt: '2026-11-01T00:00:00Z',
        },
      ],
      q,
      'run-1',
      'fixtures',
      () => '00000000-0000-4000-8000-000000000031',
    );
    expect(r.rows.length).toBe(0);
    expect(q.countByReason('unknown_shape')).toBe(1);
  });
});
