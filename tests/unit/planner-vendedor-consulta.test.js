// El Planner del vendedor quedaba sin Oferta, Facturado ni Cobrado: la consulta
// combinaba vendedor y fecha, y Firestore la rechazaba por falta de índice.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { textoStock } from '../../src/domains/mobile-shell.js';
import * as parseDateFlexible from '../../src/pure/parse-date-flexible.js';
import * as stockFreshness from '../../src/pure/stock-freshness.js';

const HTML = readFileSync('index.html', 'utf8').replace(/\r\n/g, '\n');
const tramo = (desde, hasta) => {
  const i = HTML.indexOf(desde);
  return HTML.slice(i, HTML.indexOf(hasta, i) + hasta.length);
};
const FUENTE = tramo('function _subscribePlannerPedidos() {', '\n}\n');

/** Corre la suscripción real con un Firestore simulado. */
function suscribir(userRole, docs) {
  const filtros = [];
  let recibir;
  const consulta = {
    where: (campo, op) => {
      filtros.push(`${campo} ${op}`);
      return consulta;
    },
    onSnapshot: (...a) => {
      recibir = a.find((x) => typeof x === 'function');
      return () => {};
    },
  };
  const cache = new Map();
  new Function(
    'fbDb',
    'userRole',
    'currentUser',
    'plannerPedidosCache',
    'window',
    `let unsubPlannerPedidos = null; const plannerShowClosed = false; const renderPlannerKanban = () => {};
     ${FUENTE} _subscribePlannerPedidos();`
  )({ collection: () => consulta }, userRole, { uid: 'u1' }, cache, {
    __phase0: { pure: { parseDateFlexible } },
  });
  recibir({ forEach: (f) => docs.forEach(f) });
  return { filtros, ids: [...cache.keys()] };
}

const doc = (id, dias) => ({
  id,
  data: () => ({ createdAt: new Date(Date.now() - dias * 86400000).toISOString() }),
});

describe('consulta de pedidos del Planner', () => {
  it('vendedor: filtra solo por vendedor y descarta los viejos al recibir', () => {
    const r = suscribir('vendedor', [doc('nuevo', 5), doc('viejo', 120)]);
    expect(r.filtros).toEqual(['assignedVendorUid ==']);
    expect(r.ids).toEqual(['nuevo']);
  });

  it.each(['admin', 'gerente', 'interno'])('%s: sigue consultando por fecha', (rol) => {
    const r = suscribir(rol, [doc('nuevo', 5)]);
    expect(r.filtros).toEqual(['createdAt >=']);
    expect(r.ids).toEqual(['nuevo']);
  });
});

describe('cartel de stock', () => {
  const actualizar = (minutos) => {
    const el = {};
    const lbl = {};
    const guardado = {
      source: 'firestore',
      updatedAt: Date.now() - minutos * 60000,
      status: 'FRESH',
    };
    const window = { STOCK_FRESHNESS: guardado, __phase0: { pure: { stockFreshness } } };
    const document = { getElementById: (id) => (id === 'sap-health-badge' ? el : lbl) };
    new Function('window', 'document', tramo('window._updateSapHealthBadge = function', '\n};\n'))(
      window,
      document
    );
    window._updateSapHealthBadge();
    return [el.className, textoStock(lbl.textContent)];
  };

  it('al día dice "Stock en vivo"', () => {
    expect(actualizar(3)).toEqual(['hdr-info-badge sap-ok', 'Stock en vivo · hace 3 min']);
  });

  it('si la sincronización se corta deja de estar en verde', () => {
    const [clase, texto] = actualizar(45);
    expect(clase).toContain('sap-warn');
    expect(texto).not.toContain('en vivo');
  });
});
