// Validar backorder al cargar: concurrencia real contra el emulador de Firestore.
//
// Igual que los demás *.emulator.test.js: sin FIRESTORE_EMULATOR_HOST ni
// REQUIRE_EMULATOR=1 la suite no se registra y solo corre el guard.
//
//   firebase emulators:exec --only firestore \
//     "vitest run tests/functions/backorder-carga.emulator.test.js"

import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { commitPedidoCore } from '../../functions/core/commit-pedido-core.js';
import { guardarCargaEsperaCore } from '../../functions/core/guardar-carga-espera-core.js';

const EMU = process.env.FIRESTORE_EMULATOR_HOST;
const emulatorAvailable = Boolean(EMU || process.env.REQUIRE_EMULATOR === '1');
const VDE = { uid: 'vde-1', email: 'vde@example.com', role: 'vendedor' };

describe('backorder-carga — gating', () => {
  it('suite ejecuta solo con FIRESTORE_EMULATOR_HOST o REQUIRE_EMULATOR=1', () => {
    expect(typeof emulatorAvailable).toBe('boolean');
  });
});

if (emulatorAvailable)
  describe('validar backorder al cargar, con transacciones reales', { timeout: 60000 }, () => {
    let admin;
    let app;
    let db;
    let corridas = 0;

    beforeAll(() => {
      // Sin host, el SDK buscaría un proyecto de verdad.
      if (!EMU) throw new Error('Falta FIRESTORE_EMULATOR_HOST');
      const pedir = createRequire(
        resolve(dirname(fileURLToPath(import.meta.url)), '../../functions/package.json')
      );
      admin = { ...pedir('firebase-admin/app'), ...pedir('firebase-admin/firestore') };
    });

    // Un proyecto por prueba: el stock y el interruptor son documentos únicos.
    beforeEach(async () => {
      const projectId = `demo-bo-carga-${Date.now()}-${++corridas}`;
      app = admin.initializeApp({ projectId }, projectId);
      db = admin.getFirestore(app);
      const bo = (n) => ({ code: 'CANA1', state: 'BO', qty: n, qtyOpen: n });
      const viejo = (mes, n) => ({
        clientCardCode: 'C100',
        assignedVendorUid: VDE.uid,
        ownerUid: 'otro',
        closedAt: null,
        createdAt: `2026-${mes}-01T00:00:00.000Z`,
        lines: [bo(n)],
      });
      const datos = {
        'app_config/backorder_carga': { modo: 'pantalla' },
        'app_config/stock_snapshot': {
          updatedAt: new Date(),
          source: 'SAP',
          stockSnapshotComplete: true,
          warehouseBreakdownComplete: true,
          warehouseBreakdown: JSON.stringify({
            CANA1: { 11: 50, 12: 0 },
            REEL1: { 11: 50, 12: 0 },
          }),
        },
        'roles/vde-1': { role: 'vendedor', vendor: 'VDE UNO', internalPartnerUid: 'vdi-1' },
        'client_applications/alta': {
          status: 'approved',
          cardCodeSap: 'C100',
          comercio: 'CLIENTE DE EJEMPLO',
          assignedVendor: 'VDE UNO',
        },
        'pedidos/sep': viejo('09', 30),
        'pedidos/nov': viejo('11', 15),
      };
      for (const [ruta, d] of Object.entries(datos)) await db.doc(ruta).set(d);
    });
    afterEach(() => admin.deleteApp(app));

    const docs = async (col) =>
      (await db.collection(col).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
    const abiertas = async () =>
      (await docs('revision_waitlist')).filter((w) => !w.closedAt && w.stage !== 'consumed');
    const nuevos = async () =>
      (await docs('pedidos')).filter((p) => !['sep', 'nov'].includes(p.id));
    const ajustes = async () =>
      (await docs('operations_log')).filter((l) => l.type === 'backorder_carga');
    const enBackorder = async () =>
      (await docs('pedidos'))
        .flatMap((p) => p.lines)
        .filter((l) => l.state === 'BO' && l.code === 'CANA1')
        .reduce((s, l) => s + l.qtyOpen, 0);

    const guardar = (requestId, { items, e, q }) =>
      guardarCargaEsperaCore(
        { fbDb: db },
        {
          requestId,
          orden: {
            clientName: 'CLIENTE DE EJEMPLO',
            clientCardCode: 'C100',
            assignedVendorUid: VDE.uid,
            vendorAssigned: 'VDE UNO',
            orderNumber: 801,
            items,
          },
          sourceLabel: 'creacion_manual',
          decisiones: [{ sku: 'CANA1', e, q, xVisto: 45 }],
          otros: [],
        },
        VDE
      );
    const confirmar = (draftId, waitlistOrigenId, cantidad) =>
      commitPedidoCore(
        { fbDb: db, callerRole: VDE.role, callerUid: VDE.uid },
        {
          draftId,
          waitlistOrigenId,
          cardCode: 'C100',
          clientName: 'CLIENTE DE EJEMPLO',
          clientVersion: 'v1600',
          origen: 'manual',
          ownerUid: VDE.uid,
          ownerEmail: VDE.email,
          lines: [{ sku: 'CANA1', cantidad, precio: 100 }],
          boCarga: { version: 1, decisiones: [], otros: [] },
        }
      );
    const CANA = { code: 'CANA1', desc: 'Producto', qty: 10 };
    const REEL = { code: 'REEL1', desc: 'Otro', qty: 3 };

    it('dos guardados simultáneos del mismo cliente: un ajuste y una orden abierta', async () => {
      const carga = { items: [CANA, REEL], e: 0, q: 20 };
      const rs = await Promise.all([
        guardar('req-00000001', carga),
        guardar('req-00000002', carga),
      ]);
      expect(rs.filter((r) => r.ok)).toHaveLength(1);
      expect(rs.find((r) => !r.ok)).toMatchObject({ errorCode: 'UNIFICAR_REQUERIDO' });
      expect(await enBackorder()).toBe(20);
      expect(await ajustes()).toHaveLength(1);
      const [orden, ...otras] = await abiertas();
      expect(otras).toEqual([]);
      expect(orden.items.map((it) => [it.code, it.qty])).toEqual([['REEL1', 3]]);
      const cierre = await db.doc('revision_waitlist_locks/C100').get();
      expect(cierre.data().waitlistId).toBe(orden.id);
    });

    it('decidir entregar 10 y dejar 35, y confirmar: quedan 35', async () => {
      const r = await guardar('req-00000001', { items: [CANA], e: 10, q: 35 });
      expect(r.ok).toBe(true);
      expect(await enBackorder()).toBe(45);
      expect(await confirmar('borrador-1', r.waitlistId, 10)).toMatchObject({ ok: true });
      expect(await enBackorder()).toBe(35);
      const [pedido, ...otros] = await nuevos();
      expect(otros).toEqual([]);
      expect(pedido.lines.map((l) => [l.code, l.state, l.qty])).toEqual([
        ['CANA1', 'confirmed', 10],
      ]);
      expect(await abiertas()).toEqual([]);
    });

    it('dos confirmaciones simultáneas de la misma orden: se guarda un solo pedido', async () => {
      const { waitlistId } = await guardar('req-00000001', { items: [CANA], e: 10, q: 35 });
      const rs = await Promise.all([
        confirmar('borrador-1', waitlistId, 10),
        confirmar('borrador-2', waitlistId, 10),
      ]);
      expect(rs.filter((r) => r.ok)).toHaveLength(1);
      expect(rs.find((r) => !r.ok)).toMatchObject({ errorCode: 'WAITLIST_YA_CERRADA' });
      expect(await nuevos()).toHaveLength(1);
      expect(await enBackorder()).toBe(35);
      expect(await abiertas()).toEqual([]);
    });
  });
