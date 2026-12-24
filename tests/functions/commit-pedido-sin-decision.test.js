// Sin la validación de backorder, confirmar deja todo como antes. El archivo de
// referencia se generó con commit-pedido-core.js de c9e6f72c, sin estos cambios,
// salvo el informe de backorder: el BO no vence y cuenta también los pedidos viejos.
import { expect, it } from 'vitest';
import { commitPedidoCore } from '../../functions/core/commit-pedido-core.js';
import { AHORA, asentar, HACE_UN_MINUTO, makeDb } from './commit-pedido-db-falsa.js';

const linea = (code, state, n, extra = {}) => ({ code, state, qty: n, qtyOpen: n, ...extra });
const asig = (code, n, extra) =>
  linea(code, 'ASIG', n, { asigAt: '2026-12-14T00:00:00.000Z', asigReserva: true, ...extra });
const pedido = (mes, lines, extra = {}) => ({
  clientCardCode: 'C100',
  clientName: 'CLIENTE DE EJEMPLO',
  assignedVendorUid: 'vde-1',
  ownerUid: 'vde-1',
  closedAt: null,
  createdAt: `2026-${mes}-01T00:00:00.000Z`,
  lines,
  ...extra,
});
const espera = (items, extra = {}) => ({
  clientCardCode: 'C100',
  assignedVendorUid: 'vde-1',
  ownerUid: 'vde-1',
  createdAt: '2026-12-01T00:00:00.000Z',
  stage: 'pending',
  closedAt: null,
  items,
  ...extra,
});
const dosPedidos = () => ({
  sep: pedido('09', [linea('CANA1', 'BO', 30), linea('REEL1', 'BO', 8)]),
  nov: pedido('11', [linea('CANA1', 'BO', 15)]),
  ajeno: pedido('08', [linea('CANA1', 'BO', 7), asig('CANA1', 3)], { clientCardCode: 'C200' }),
});
const mixto = (extra = {}) => ({
  sep: pedido('09', [asig('CANA1', 5), linea('CANA1', 'BO', 30), linea('REEL1', 'BO', 8)], extra),
  nov: pedido('11', [linea('CANA1', 'BO', 15)]),
});
const ref = (qtyAsignada, sku = 'CANA1') => ({ pedidoId: 'sep', lineIndex: 0, sku, qtyAsignada });
const deAsignado = (cantidad, refs) => ({
  sku: 'CANA1',
  cantidad,
  precio: 100,
  origenLinea: 'stock-asignado',
  asigRefs: refs,
});
const revertida = { asigRevertidaReason: 'asig_sin_stock_revertida_a_bo' };
const saldo = (warehouse, reservedApp) => ({
  sku: 'CANA1',
  warehouse,
  active: true,
  complete: true,
  reservedApp,
  sapDeductedApp: 0,
});
const manual = (lines, extra = {}) => ({ origen: 'manual', lines, ...extra });
const cpst = (lines, extra = {}) => ({
  origen: 'cpst',
  waitlistOrigenId: 'w1',
  autoAcceptStockChange: true,
  lines,
  ...extra,
});
const cana = (cantidad, extra = {}) => ({ sku: 'CANA1', cantidad, precio: 100, ...extra });

const CASOS = {
  'directo con repetidos y stock': {
    payload: manual([cana(35), { sku: 'reel1', cantidad: 2, precio: 50, notas: 'n' }]),
  },
  'directo con faltante aceptado': {
    payload: manual([cana(80)], { autoAcceptStockChange: true }),
  },
  'directo con faltante sin aceptar': { payload: manual([cana(80)]) },
  'faltante que la pantalla ya mostraba': {
    payload: manual([cana(80)], { clientStock: { CANA1: { fisicoDep11: 50, libre: 47 } } }),
  },
  'excel con el SKU en dos renglones': {
    payload: manual([cana(5), cana(6, { precio: 90 })], { origen: 'excel' }),
  },
  'desde espera': {
    payload: manual([cana(10)], { waitlistOrigenId: 'w1' }),
    espera: { w1: espera([{ code: 'CANA1', qty: 10 }]) },
  },
  'stock asignado y sueltas': {
    payload: cpst([deAsignado(15, [ref(5)]), { sku: 'REEL1', cantidad: 3, precio: 50 }]),
    pedidos: mixto,
    espera: { w1: espera([{ code: 'CANA1', qty: 15, asigRefs: [ref(5)] }]) },
  },
  'asignación que volvió a backorder, con reintento': {
    payload: cpst([deAsignado(15, [ref(5)])]),
    pedidos: () => ({
      sep: pedido('09', [linea('CANA1', 'BO', 5, revertida), linea('CANA1', 'BO', 30)]),
    }),
    espera: { w1: espera([{ code: 'CANA1', qty: 15, asigRefs: [ref(5)] }]) },
    fallas: 1,
  },
  'referencia inválida': {
    payload: cpst([deAsignado(15, [ref(5, 'OTRO')])]),
    pedidos: mixto,
    espera: { w1: espera([{ code: 'CANA1', qty: 15 }]) },
  },
  'generar backorder': {
    payload: manual([cana(10)], {
      origen: 'manual_backorder',
      linesPrebuilt: [linea('CANA1', 'ASIG', 4), linea('CANA1', 'BO', 6)],
    }),
  },
  'generar backorder vacío': {
    payload: manual([cana(10)], { origen: 'manual_backorder', linesPrebuilt: [] }),
  },
  'interno: no descuenta pedidos de otra pareja': {
    payload: manual([cana(40)]),
    pedidos: () => ({
      ...dosPedidos(),
      sep: pedido('09', [linea('CANA1', 'BO', 30)], { ownerUid: 'x', assignedVendorUid: 'x' }),
    }),
    rol: 'interno',
    uid: 'vdi-1',
  },
  'vendedor con una espera ajena': {
    payload: manual([cana(10)], { waitlistOrigenId: 'w1' }),
    espera: { w1: espera([], { ownerUid: 'x', assignedVendorUid: 'x' }) },
  },
  'con saldo de reservas': {
    payload: cpst([deAsignado(15, [ref(5)])]),
    pedidos: mixto,
    espera: { w1: espera([{ code: 'CANA1', qty: 15 }]) },
    reservas: true,
  },
  'stock en vivo': {
    payload: manual([cana(10)], { autoAcceptStockChange: true }),
    vivo: { CANA1: 7 },
  },
};

function preparar({ pedidos = dosPedidos, espera: esperas = {}, reservas }, modo) {
  return makeDb({
    app_config: {
      ...(modo && { backorder_carga: { modo } }),
      ...(reservas && { stock_reservation_ledger_control: { enabled: true } }),
      stock_snapshot: {
        updatedAt: HACE_UN_MINUTO,
        source: 'SAP',
        stockSnapshotComplete: true,
        warehouseBreakdownComplete: true,
        warehouseBreakdown: JSON.stringify({ CANA1: { 11: 50, 12: 0 }, REEL1: { 11: 9 } }),
      },
    },
    pedidos: pedidos(),
    revision_waitlist: structuredClone(esperas),
    roles: { 'vde-1': { role: 'vendedor', vendor: 'VDE UNO', internalPartnerUid: 'vdi-1' } },
    client_applications: {
      alta: {
        status: 'approved',
        cardCodeSap: 'C100',
        comercio: 'CLIENTE DE EJEMPLO',
        assignedVendor: 'VDE UNO',
      },
    },
    ...(reservas && {
      stock_reservation_ledger: { '11--CANA1': saldo(11, 5), '12--CANA1': saldo(12, 0) },
    }),
  });
}

async function correr(caso, modo) {
  const db = preparar(caso, modo);
  db.contencion.fallas = caso.fallas || 0;
  const { rol = 'vendedor', uid = 'vde-1', vivo } = caso;
  const deps = {
    fbDb: db.fbDb,
    now: () => AHORA,
    callerRole: rol,
    callerUid: uid,
    ...(vivo && {
      fetchStockLive: async () => ({ ok: true, skusLive: Object.keys(vivo), fisicoDep11: vivo }),
    }),
  };
  const payload = {
    draftId: 'borrador-1',
    cardCode: 'C100',
    clientName: 'CLIENTE DE EJEMPLO',
    clientVersion: 'v1600',
    ownerUid: uid,
    ownerEmail: `${uid}@example.com`,
    month: 'Diciembre 2026',
    ...structuredClone(caso.payload),
  };
  const respuesta = await commitPedidoCore(deps, payload);
  await asentar();
  const repetida = await commitPedidoCore(deps, payload);
  await asentar();
  const { app_config, operations_log = {}, ...estado } = db.estado;
  const registros = Object.values(operations_log)
    .filter((l) => l.type !== 'commit_phase_timers')
    .map(({ memBaselineMb, memPeakMb, memDeltaMb, ...l }) => l);
  // Pasa por JSON: descarta las funciones del desglose de stock de la respuesta.
  const escrituras = db.ops.map((o) => `${o.tipo} ${o.col}/${o.id}`);
  return JSON.parse(JSON.stringify({ respuesta, repetida, estado, registros, escrituras }));
}

const REFERENCIA = '../fixtures/commit-pedido-sin-decision.json';
const correrTodos = async (modo) => {
  const out = {};
  for (const [nombre, caso] of Object.entries(CASOS)) out[nombre] = await correr(caso, modo);
  return `${JSON.stringify(out, null, 1)}\n`;
};

it.each([
  ['sin interruptor', undefined],
  ['apagado', 'apagado'],
  ['con un valor desconocido', 'otro'],
])('%s: mismo resultado que antes', async (_n, modo) => {
  await expect(await correrTodos(modo)).toMatchFileSnapshot(REFERENCIA);
});
