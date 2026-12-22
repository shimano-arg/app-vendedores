// @ts-check
// Mejora de velocidad 5, paso 1: medir cuánto tarda cada parte de la
// confirmación. Solo agrega marcas al registro commit_phase_timers; el pedido
// se guarda igual (eso lo cuida commit-pedido-sin-decision.test.js).
import { expect, it } from 'vitest';
import { commitPedidoCore } from '../../functions/core/commit-pedido-core.js';
import { AHORA, asentar, HACE_UN_MINUTO, makeDb } from './commit-pedido-db-falsa.js';

function preparar(uid) {
  return makeDb({
    app_config: {
      stock_snapshot: {
        updatedAt: HACE_UN_MINUTO,
        source: 'SAP',
        stockSnapshotComplete: true,
        warehouseBreakdownComplete: true,
        warehouseBreakdown: JSON.stringify({ CANA1: { 11: 50, 12: 0 } }),
      },
    },
    pedidos: {},
    revision_waitlist: {},
    roles: { [uid]: { role: 'vendedor', vendor: 'VDE UNO', internalPartnerUid: 'vdi-1' } },
    client_applications: {
      alta: {
        status: 'approved',
        cardCodeSap: 'C100',
        comercio: 'CLIENTE DE EJEMPLO',
        assignedVendor: 'VDE UNO',
      },
    },
  });
}

async function confirmar(uid) {
  const db = preparar(uid);
  const r = await commitPedidoCore(
    {
      fbDb: db.fbDb,
      now: () => AHORA,
      callerRole: 'vendedor',
      callerUid: uid,
      fetchStockLive: async () => ({ ok: true, skusLive: ['CANA1'], fisicoDep11: { CANA1: 40 } }),
    },
    {
      draftId: `borrador-${uid}`,
      cardCode: 'C100',
      clientName: 'CLIENTE DE EJEMPLO',
      clientVersion: 'v1600',
      ownerUid: uid,
      ownerEmail: `${uid}@example.com`,
      month: 'Diciembre 2026',
      origen: 'manual',
      autoAcceptStockChange: true,
      lines: [{ sku: 'CANA1', cantidad: 5, precio: 100 }],
    }
  );
  await asentar();
  const tiempos = Object.values(db.estado.operations_log || {}).filter(
    (l) => l.type === 'commit_phase_timers'
  );
  return { r, tiempos };
}

it('registra los tiempos de todas las confirmaciones, no de 1 de cada 5 vendedores', async () => {
  for (const uid of ['vde-1', 'vde-2', 'vde-3', 'vde-4', 'vde-5', 'vde-6']) {
    const { r, tiempos } = await confirmar(uid);
    expect(r.ok).toBe(true);
    expect(tiempos).toHaveLength(1);
  }
});

it('separa el tramo final en partes, en orden', async () => {
  const { tiempos } = await confirmar('vde-1');
  const fases = tiempos[0].phases;
  const orden = [
    'waitlist_check',
    'vendor_resolve',
    'preparar_carga',
    'tx_stock_leido',
    'tx_sap_vivo',
    'tx_pedidos_abiertos',
    'tx_repartos',
    'transaction',
  ];
  for (const f of orden) expect(fases[f], f).toBeTypeOf('number');
  const valores = orden.map((f) => fases[f]);
  expect([...valores].sort((a, b) => a - b)).toEqual(valores);
  expect(tiempos[0].outcome).toBe('ok');
});
