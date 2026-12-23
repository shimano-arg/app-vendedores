// Pedidos inventados, uno o más por columna. Sin datos reales.
export const AHORA = '2026-12-23T15:00:00.000Z';
const base = (id, extra) => ({
  id,
  clientName: `CLIENTE ${id.toUpperCase()}`,
  vendorAssigned: 'VENDEDOR A',
  orderNumber: String(100 + id.length),
  createdAt: '2026-12-10T15:00:00.000Z',
  totalAmountArs: 1000,
  lines: [{ code: 'X1', qty: 10, precio: 100, state: 'confirmed' }],
  ...extra,
});
const sap = { docNum: 9001, transferredAt: '2026-12-11T15:00:00.000Z' };
const conOrden = {
  ...sap,
  orderDocEntry: 5,
  orderDocNum: 8001,
  orderSyncedAt: '2026-12-12T15:00:00.000Z',
};
const facturado = {
  transferidoSAP: conOrden,
  lines: [{ code: 'X1', qty: 10, qtyInvoiced: 10, precio: 100 }],
  firstInvoicedAt: '2026-12-14T15:00:00.000Z',
};

export const PEDIDOS = [
  base('oferta1', { transferidoSAP: sap }),
  base('oferta2', { transferidoSAP: sap, closedAt: '2026-12-15T15:00:00.000Z' }),
  base('orden1', { transferidoSAP: conOrden, plannerGrupo: 'g1', observaciones: 'Frágil <b>' }),
  base('orden22', { transferidoSAP: conOrden, plannerGrupo: 'g1', plannerStage: 'listo_facturar' }),
  base('fact1', { ...facturado, invoicedAmount: 900 }),
  base('fact22', { ...facturado, createdAt: '2026-11-10T15:00:00.000Z', invoicedAmount: 800 }),
  base('fact333', facturado),
  base('cobr1', {
    ...facturado,
    invoicedAmount: 700,
    paidAmount: 700,
    paidStatus: 'paid',
    cobradoAt: '2026-12-20T15:00:00.000Z',
    closedAt: '2026-12-20T15:00:00.000Z',
    closedReason: 'all_invoiced',
  }),
  base('cobr22', { ...facturado, invoicedAmount: 600, paidAmount: 200, paidStatus: 'partial' }),
  base('cobr333', { ...facturado, invoicedAmount: 500, plannerStage: 'cobrado_parcial' }),
];
export const ESPERA = [
  {
    id: 'esp1',
    clientName: 'CLIENTE ESP1',
    orderNumber: '77',
    createdAt: '2026-12-09T15:00:00.000Z',
    lines: [],
  },
];
