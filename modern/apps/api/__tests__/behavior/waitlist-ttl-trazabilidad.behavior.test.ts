import { describe, it, expect, beforeEach } from 'vitest';
import { createWaitlistRepository } from '../../src/repositories/waitlist.repository';
import { createWaitlistTtlWithTracing } from '../../src/workers/waitlist-ttl';

/**
 * R24 P11.D — Worker TTL con trazabilidad.
 *
 * Reconciliacion legacy:
 *   - TTL 7d solo para source='stock-asignado-batch' (legacy v1280).
 *   - Otras sources: sin TTL automatico (fallback opcional).
 *   - TTL 60d legacy NO es sobre waitlists, es sobre lineas ASIG.
 *
 * Invariantes:
 *   - No se borra ninguna fila; expiradas quedan con state='expired'.
 *   - listByVendor por default NO ve expiradas.
 *   - Si la WL tiene sourceAsigId, al expirar se reporta asigReleased.
 */

function iso(baseIso: string, daysDelta: number): string {
  return new Date(Date.parse(baseIso) + daysDelta * 86_400_000).toISOString();
}

describe('waitlist TTL con trazabilidad (R24 P11.D)', () => {
  let waitlistRepo: ReturnType<typeof createWaitlistRepository>;

  beforeEach(() => {
    waitlistRepo = createWaitlistRepository();
    waitlistRepo._fixtureReset();
  });

  // Tabla de casos source x edad -> esperado
  const cases: Array<{
    desc: string;
    source: string | null;
    daysAgo: number;
    fallbackOlderDays?: number;
    expected: 'not_expired' | 'expired' | 'expired_and_asig_released';
    withAsig?: boolean;
  }> = [
    {
      desc: 'source=stock-asignado-batch, dia 6 -> no expira',
      source: 'stock-asignado-batch',
      daysAgo: 6,
      expected: 'not_expired',
    },
    {
      desc: 'source=stock-asignado-batch, dia 8 -> expira (TTL 7d)',
      source: 'stock-asignado-batch',
      daysAgo: 8,
      expected: 'expired',
    },
    {
      desc: 'source=stock-asignado-batch, dia 8 con asig -> expira y libera asig',
      source: 'stock-asignado-batch',
      daysAgo: 8,
      expected: 'expired_and_asig_released',
      withAsig: true,
    },
    {
      desc: 'source=crear-manual, dia 59 sin fallback -> no expira',
      source: 'crear-manual',
      daysAgo: 59,
      expected: 'not_expired',
    },
    {
      desc: 'source=crear-manual, dia 61 con fallback 60d -> expira',
      source: 'crear-manual',
      daysAgo: 61,
      fallbackOlderDays: 60,
      expected: 'expired',
    },
    {
      desc: 'source null, dia 10 sin fallback -> no expira',
      source: null,
      daysAgo: 10,
      expected: 'not_expired',
    },
  ];

  for (const tc of cases) {
    it(tc.desc, async () => {
      const w = await waitlistRepo.create({
        vendedorId: 'v1',
        clienteId: `c-${tc.source ?? 'null'}-${tc.daysAgo}`,
        items: [{ sku: 'SKU-X', cantidad: 1, precioUnitario: 100 }],
        source: tc.source,
        sourceAsigId: tc.withAsig ? 'asig-fake-1' : null,
      });
      waitlistRepo._fixtureBackdate(w.id, tc.daysAgo);
      const worker = createWaitlistTtlWithTracing(waitlistRepo);
      const r = await worker.run({ fallbackOlderDays: tc.fallbackOlderDays });

      const after = await waitlistRepo.getById(w.id);
      expect(after).not.toBeNull();
      if (tc.expected === 'not_expired') {
        expect(after?.state).toBe('open');
        expect(after?.expiredAt).toBeNull();
        expect(r.expired).toBe(0);
      } else {
        expect(after?.state).toBe('expired');
        expect(after?.expiredAt).not.toBeNull();
        expect(r.expired).toBe(1);
        if (tc.expected === 'expired_and_asig_released') {
          expect(r.asigReleased).toBe(1);
        } else {
          expect(r.asigReleased).toBe(0);
        }
      }
    });
  }

  it('invariante: fila expirada NO se borra, queda en waitlists', async () => {
    const w = await waitlistRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      items: [{ sku: 'SKU-X', cantidad: 2, precioUnitario: 500 }],
      source: 'stock-asignado-batch',
    });
    waitlistRepo._fixtureBackdate(w.id, 10);
    const worker = createWaitlistTtlWithTracing(waitlistRepo);
    await worker.run();
    // La fila sigue existiendo con items y metadata.
    const still = await waitlistRepo.getById(w.id);
    expect(still).not.toBeNull();
    expect(still?.state).toBe('expired');
    expect(still?.expiredAt).not.toBeNull();
    expect(still?.items.length).toBe(1);
    expect(still?.items[0]?.sku).toBe('SKU-X');
  });

  it('invariante: listByVendor por default excluye expired', async () => {
    const wActive = await waitlistRepo.create({
      vendedorId: 'v1',
      clienteId: 'c-active',
      items: [{ sku: 'A', cantidad: 1, precioUnitario: 100 }],
      source: 'crear-manual',
    });
    const wStale = await waitlistRepo.create({
      vendedorId: 'v1',
      clienteId: 'c-stale',
      items: [{ sku: 'B', cantidad: 1, precioUnitario: 100 }],
      source: 'stock-asignado-batch',
    });
    waitlistRepo._fixtureBackdate(wStale.id, 10);
    const worker = createWaitlistTtlWithTracing(waitlistRepo);
    await worker.run();

    const visible = await waitlistRepo.listByVendor('v1', false);
    const visibleIds = visible.map((x) => x.id);
    expect(visibleIds).toContain(wActive.id);
    expect(visibleIds).not.toContain(wStale.id);

    // includeExpired=true devuelve ambas (auditoria).
    const all = await waitlistRepo.listByVendor('v1', false, { includeExpired: true });
    const allIds = all.map((x) => x.id);
    expect(allIds).toContain(wStale.id);
  });

  it('idempotencia: 2 corridas no vuelven a expirar la misma WL', async () => {
    const w = await waitlistRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      items: [{ sku: 'X', cantidad: 1, precioUnitario: 100 }],
      source: 'stock-asignado-batch',
      sourceAsigId: 'asig-1',
    });
    waitlistRepo._fixtureBackdate(w.id, 10);
    const worker = createWaitlistTtlWithTracing(waitlistRepo);
    const r1 = await worker.run();
    const r2 = await worker.run();
    expect(r1.expired).toBe(1);
    expect(r1.asigReleased).toBe(1);
    expect(r2.expired).toBe(0);
    expect(r2.asigReleased).toBe(0);
  });

  it('reloj controlado: nowIso define si expira sin tocar Date.now', async () => {
    const w = await waitlistRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      items: [{ sku: 'X', cantidad: 1, precioUnitario: 100 }],
      source: 'stock-asignado-batch',
    });
    // Backdate 5 dias -> aun no expira a hoy. Pero si consultamos "ahora+5d"
    // deberia expirar.
    waitlistRepo._fixtureBackdate(w.id, 5);
    const worker = createWaitlistTtlWithTracing(waitlistRepo);
    const r1 = await worker.run({ nowIso: new Date().toISOString() });
    expect(r1.expired).toBe(0);
    const future = iso(new Date().toISOString(), 5);
    const r2 = await worker.run({ nowIso: future });
    expect(r2.expired).toBe(1);
  });

  it('dryRun no muta state ni libera ASIG', async () => {
    const w = await waitlistRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      items: [{ sku: 'X', cantidad: 1, precioUnitario: 100 }],
      source: 'stock-asignado-batch',
      sourceAsigId: 'asig-1',
    });
    waitlistRepo._fixtureBackdate(w.id, 10);
    const worker = createWaitlistTtlWithTracing(waitlistRepo);
    const r = await worker.run({ dryRun: true });
    expect(r.detected).toBe(1);
    expect(r.expired).toBe(0);
    expect(r.asigReleased).toBe(0);
    const after = await waitlistRepo.getById(w.id);
    expect(after?.state).toBe('open');
  });

  it('materializadas no se expiran aunque sean viejas', async () => {
    const w = await waitlistRepo.create({
      vendedorId: 'v1',
      clienteId: 'c1',
      items: [{ sku: 'X', cantidad: 1, precioUnitario: 100 }],
      source: 'stock-asignado-batch',
    });
    waitlistRepo._fixtureBackdate(w.id, 30);
    await waitlistRepo.markMaterialized(w.id, 'ped-1', { byVendorKey: 'v1', isAdmin: false });
    const worker = createWaitlistTtlWithTracing(waitlistRepo);
    const r = await worker.run();
    expect(r.expired).toBe(0);
    const after = await waitlistRepo.getById(w.id);
    expect(after?.state).toBe('fulfilled');
  });
});
