// Backorder en el celular: el vendedor sube o baja unidades de sus clientes.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { adjustBackorderCore } from '../../functions/core/adjust-backorder-core.js';
import { PACHI_UIDS } from '../../functions/core/caller-role-gate.js';

const VDE = { uid: 'vde-1', email: 'vde@example.com', role: 'vendedor' };
const INT = { uid: 'int-1', email: 'int@example.com', role: 'interno' };
const ROLES = {
  'vde-1': { role: 'vendedor', internalPartnerUid: 'int-1' },
  'vde-2': { role: 'vendedor', internalPartnerUid: 'int-2' },
};
const bo = (qty, extra = {}) => ({ code: 'SKU1', state: 'BO', qty, qtyOpen: qty, ...extra });

function armar(pedido) {
  const doc = pedido && { assignedVendorUid: 'vde-1', ownerUid: 'gerente-1', ...pedido };
  const estado = { doc, escrituras: 0 };
  const db = {
    collection: () => ({ doc: (id) => ({ id }) }),
    runTransaction: (fn) =>
      fn({
        get: async () => ({ exists: !!estado.doc, data: () => structuredClone(estado.doc) }),
        update: (_ref, cambios) => {
          estado.escrituras++;
          Object.assign(estado.doc, cambios);
        },
      }),
  };
  const getRoleDoc = async (uid) => ROLES[uid] || null;
  const ajustar = (delta, auth = VDE, sku = 'SKU1') =>
    adjustBackorderCore(
      { fbDb: db, getRoleDoc, now: () => new Date('2026-12-15T10:00:00Z') },
      { pedidoId: 'p1', sku, delta },
      auth
    );
  return { estado, ajustar };
}

describe('adjustBackorderCore', () => {
  it('sube sin exigir stock libre y registra quién fue', async () => {
    const { estado, ajustar } = armar({ lines: [bo(3)] });
    expect(await ajustar(1)).toMatchObject({ ok: true, qty: 4 });
    expect(estado.doc.lines[0]).toMatchObject({ qty: 4, qtyOpen: 4, state: 'BO' });
    expect(estado.doc.repartoHistory).toEqual([
      expect.objectContaining({
        sku: 'SKU1',
        delta: 1,
        baselineBefore: 3,
        newQty: 4,
        by: VDE.email,
      }),
    ]);
  });

  it('dos ajustes seguidos se acumulan', async () => {
    const { estado, ajustar } = armar({ lines: [bo(3)] });
    await ajustar(1);
    await ajustar(1);
    expect(estado.doc.lines[0].qtyOpen).toBe(5);
    expect(estado.doc.repartoHistory).toHaveLength(2);
  });

  it('bajar la última unidad cancela la línea', async () => {
    const { estado, ajustar } = armar({ lines: [bo(1)] });
    expect(await ajustar(-1)).toMatchObject({ ok: true, qty: 0 });
    expect(estado.doc.lines[0]).toMatchObject({ qtyOpen: 0, state: 'cancelled' });
  });

  it('con el mismo SKU asignado, confirmado y en backorder, solo toca el backorder', async () => {
    const asig = bo(5, { state: 'ASIG' });
    const conf = bo(2, { state: 'confirmed' });
    const { estado, ajustar } = armar({ lines: [asig, conf, bo(3)] });
    await ajustar(-1);
    expect(estado.doc.lines[0]).toEqual(asig);
    expect(estado.doc.lines[1]).toEqual(conf);
    expect(estado.doc.lines[2].qtyOpen).toBe(2);
  });

  it.each([
    [
      'cliente de otro vendedor',
      { assignedVendorUid: 'vde-2', lines: [bo(3)] },
      'PERMISSION_DENIED',
    ],
    ['pedido sin vendedor', { assignedVendorUid: '', lines: [bo(3)] }, 'PERMISSION_DENIED'],
    ['pedido cerrado', { closedAt: '2026-12-01', lines: [bo(3)] }, 'NO_BACKORDER'],
    ['solo stock asignado', { lines: [bo(3, { state: 'ASIG' })] }, 'NO_BACKORDER'],
    ['sin líneas', {}, 'NO_BACKORDER'],
    ['pedido inexistente', null, 'NOT_FOUND'],
  ])('rechaza sin escribir: %s', async (_n, pedido, errorCode) => {
    const { estado, ajustar } = armar(pedido);
    const r = await ajustar(1);
    expect(r).toMatchObject({ ok: false, errorCode });
    expect(r.message).toBeTruthy();
    expect(estado.escrituras).toBe(0);
  });

  it.each(['admin', 'gerente', 'viewer', ''])('rechaza el rol "%s"', async (role) => {
    const { estado, ajustar } = armar({ lines: [bo(3)] });
    expect(await ajustar(1, { ...VDE, role })).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
    expect(estado.escrituras).toBe(0);
  });

  it('vendedor: también el pedido que cargó él para un cliente ajeno', async () => {
    for (const campo of ['ownerUid', 'cargadoPorUid']) {
      const { ajustar } = armar({ assignedVendorUid: 'vde-2', [campo]: 'vde-1', lines: [bo(3)] });
      expect(await ajustar(1)).toMatchObject({ ok: true, qty: 4 });
    }
  });

  it.each([
    ['que cargó él', { assignedVendorUid: 'vde-2', cargadoPorUid: 'int-1' }],
    ['de su cliente, cargado por otro', { assignedVendorUid: 'int-1', ownerUid: 'admin-1' }],
    ['de su cliente, sin dueño', { assignedVendorUid: 'int-1', ownerUid: null }],
    ['de un vendedor de su pareja', { assignedVendorUid: 'vde-1', ownerUid: 'vde-1' }],
  ])('interno: ajusta el pedido %s', async (_n, pedido) => {
    const { estado, ajustar } = armar({ ...pedido, lines: [bo(3)] });
    expect(await ajustar(-1, INT)).toMatchObject({ ok: true, qty: 2 });
    expect(estado.doc.lastRepartoBy).toBe(INT.email);
  });

  it('interno: no ajusta el de otra pareja', async () => {
    const { estado, ajustar } = armar({
      assignedVendorUid: 'vde-2',
      ownerUid: 'vde-2',
      lines: [bo(3)],
    });
    expect(await ajustar(1, INT)).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
    expect(estado.escrituras).toBe(0);
  });

  it('rechaza el perfil restringido, que solo mira', async () => {
    const uid = PACHI_UIDS[0];
    const { estado, ajustar } = armar({ assignedVendorUid: uid, lines: [bo(3)] });
    expect(await ajustar(1, { ...VDE, uid })).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
    expect(estado.escrituras).toBe(0);
  });

  it.each([0, 2, -5, 0.5, '1', Number.NaN, undefined])('rechaza delta %s', async (delta) => {
    const { estado, ajustar } = armar({ lines: [bo(3)] });
    expect(await ajustar(delta)).toMatchObject({ errorCode: 'VALIDATION_ERROR' });
    expect(estado.escrituras).toBe(0);
  });

  it('no pasa de 10.000 unidades', async () => {
    const { ajustar } = armar({ lines: [bo(10000)] });
    expect(await ajustar(1)).toMatchObject({ errorCode: 'VALIDATION_ERROR' });
  });
});

describe('adjustBackorderCF', () => {
  it('lee el rol en el servidor y lo pasa al core', () => {
    const src = readFileSync('functions/index.js', 'utf8');
    const cf = src.slice(src.indexOf('export const adjustBackorderCF'));
    const cuerpo = cf.slice(0, cf.indexOf('\n);'));
    expect(cuerpo).toContain("_requireApprovedRole(db, auth, 'adjust_backorder')");
    expect(cuerpo).toMatch(/uid: auth\.uid,\s*email,\s*role,?\s*\}/);
  });
});
