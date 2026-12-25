// Planner: el tablero que se ve, y cuándo se dibuja. Corre el código real del
// index con pedidos inventados.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as grupos from '../../src/domains/planner/grupos.js';
import * as parseDateFlexible from '../../src/pure/parse-date-flexible.js';
import * as vaASap from '../../src/pure/pedido-va-a-sap.js';
import * as edad from '../../src/pure/planner-column-age.js';

const HTML = readFileSync('index.html', 'utf8').replace(/\r\n/g, '\n');
const tramo = (desde, hasta) => {
  const i = HTML.indexOf(desde);
  const j = HTML.indexOf(hasta, i);
  if (i < 0 || j < 0) throw new Error(`No está en index.html: ${desde} … ${hasta}`);
  return HTML.slice(i, j);
};

const CODIGO = [
  tramo('const LEGACY_VENDOR_ALIAS', 'window._canonVendor'),
  tramo('function computeColumn(pedido)', '// v1005: Planner sub-tab toggle'),
  tramo('function openPlannerBoardModal()', '// =========='),
  tramo('const PLANNER_COLUMNS = [', '// v1006 Planner: drag-drop handlers'),
  tramo('function _plannerJuntas(id)', '// Única escritura manual del tablero'),
  tramo("const PLANNER_LISTO = 'listo_facturar'", 'const PLANNER_EVENTOS'),
  tramo('function _plannerFacturacionHtml', '// Detalle de la tarjeta: una sección'),
  tramo('function _subscribePlannerPedidos()', 'async function togglePlannerWaitlistState'),
  tramo('function _plannerFmtDate(ts)', '// v1006 Planner modal state vars'),
].join('\n');

const AHORA = new Date('2026-12-20T15:00:00.000Z');
const FECHA = { day: '2-digit', month: '2-digit' };
const PESOS = { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 };

/** Elemento mínimo: alcanza para lo que usa el tablero. */
function elemento() {
  return {
    style: {},
    dataset: {},
    hijos: [],
    get firstChild() {
      return this.hijos[0];
    },
    removeChild() {
      this.hijos.shift();
    },
    appendChild(h) {
      this.hijos.push(h);
    },
    replaceChildren(...h) {
      this.hijos = h;
    },
    querySelectorAll: () => [],
    addEventListener() {},
  };
}

/** Arma el Planner con un Firestore simulado. */
function armar({ abierto = true, politica = () => true, rol = 'admin' } = {}) {
  const els = {};
  const document = {
    // biome-ignore lint/suspicious/noAssignInExpressions: elementos a demanda
    getElementById: (id) => (els[id] ??= elemento()),
    createElement: elemento,
  };
  const raiz = document.getElementById('planner-kanban-root');
  let html = '';
  let dibujos = 0;
  Object.defineProperty(raiz, 'innerHTML', {
    get: () => html,
    set: (v) => {
      html = v;
      dibujos++;
    },
  });
  const modal = document.getElementById('planner-board-modal');
  modal.style.display = abierto ? 'flex' : 'none';

  const avisos = {};
  const consulta = (nombre) => {
    const q = {
      where: () => q,
      orderBy: () => q,
      onSnapshot: (...a) => {
        avisos[nombre] = a.find((x) => typeof x === 'function');
        return () => {};
      },
    };
    return q;
  };
  const window = {
    plannerGrupos: grupos,
    _applyReadPolicyDecision: vi.fn(politica),
    _waitlistMasterVendor: () => '',
    __phase0: {
      pure: { parseDateFlexible, ...vaASap, ...edad, firestoreReadPolicy: {} },
    },
  };
  function Option(texto, value) {
    return { texto, value };
  }
  const api = new Function(
    'window',
    'document',
    'Option',
    'fbDb',
    'userRole',
    `const assignedVendor = 'V', currentUser = { uid: 'u1' };
     const plannerShowClosed = false;
     const getMyAllowedVendorKeys = () => new Set();
     const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
     const escapeAttr = escapeHtml;
     const renderPlannerConfig = () => {}, setPlannerSubtab = () => {};
     const startPlannerSyncCountdown = () => {}, stopPlannerSyncCountdown = () => {};
     const onPlannerCardDragStart = null, onPlannerCardDragEnd = null;
     const onPlannerColDragOver = null, onPlannerColDrop = null, onPlannerColDragLeave = null;
     var plannerPedidosCache = new Map(), plannerWaitlistCache = new Map();
     var plannerResponsablesCache = {};
     var unsubPlannerPedidos = null, unsubPlannerWaitlist = null, unsubPlannerConfig = null;
     ${CODIGO}
     return {
       pedidos: plannerPedidosCache, espera: plannerWaitlistCache,
       dibujar: renderPlannerKanban, escuchar: attachPlannerListeners,
       suscribirPedidos: _subscribePlannerPedidos,
       abrir: openPlannerBoardModal, cerrar: closePlannerBoardModal,
       fecha: _plannerFmtDate, pesos: _plannerArs, tarjeta: renderPlannerCard,
     };`
  )(window, document, Option, { collection: consulta, doc: () => consulta('config') }, rol);
  return {
    ...api,
    window,
    modal,
    avisos,
    html: () => html,
    dibujos: () => dibujos,
  };
}

const linea = (extra) => ({
  code: 'SKU1',
  state: 'confirmed',
  qty: 2,
  qtyOpen: 2,
  precio: 1500.5,
  ...extra,
});
const PEDIDOS = [
  {
    id: 'o1',
    clientName: 'Cliente <Uno>',
    vendorAssigned: 'VENDEDOR A',
    createdAt: '2026-12-15T15:00:00.000Z',
    orderNumber: 'ORDEN 1',
    transferidoSAP: { docNum: 101, transferredAt: '2026-12-16T15:00:00.000Z' },
    lines: [linea(), linea({ qty: 3, enTransito: true })],
    observaciones: 'Entregar a la mañana',
  },
  {
    id: 'o2',
    clientName: 'Cliente Dos',
    createdAt: { toDate: () => new Date('2026-12-18T15:00:00.000Z') },
    orderNumber: 'ORDEN 2',
    transferidoSAP: { docNum: 102 },
    closedAt: '2026-12-19T15:00:00.000Z',
    closedReason: 'sap_manual_close',
    lines: [],
  },
  ...['3', '4'].map((n) => ({
    id: `s${n}`,
    clientName: 'Cliente Tres',
    vendorAssigned: 'VENDEDOR B',
    createdAt: `2026-12-1${n}T15:00:00.000Z`,
    orderNumber: `ORDEN ${n}`,
    plannerGrupo: 'g1',
    plannerStage: 'listo_facturar',
    transferidoSAP: { docNum: 200 + Number(n), orderDocEntry: 9, orderDocNum: 300 + Number(n) },
    lines: [linea({ qty: Number(n), enTransito: true })],
  })),
  {
    id: 'f1',
    clientName: 'Cliente Cuatro',
    vendorAssigned: 'VENDEDOR A',
    createdAt: Date.parse('2026-12-10T15:00:00.000Z'),
    orderNumber: 'ORDEN 5',
    firstInvoicedAt: '2026-12-12T15:00:00.000Z',
    transferidoSAP: { docNum: 105, orderDocEntry: 10, orderDocNum: 305 },
    lines: [linea({ qtyInvoiced: 1 })],
  },
  {
    id: 'c1',
    clientName: 'Cliente Cinco',
    vendorAssigned: 'VENDEDOR B',
    createdAt: '2026-12-05T15:00:00.000Z',
    orderNumber: 'ORDEN 6',
    paidStatus: 'paid',
    paidAmount: 1234567.89,
    cobradoAt: '2026-12-11T15:00:00.000Z',
    plannerAttachments: [{}, {}],
    lines: [linea({ qtyInvoiced: 2 })],
  },
  {
    id: 'viejo',
    clientName: 'De otro mes',
    createdAt: '2026-11-05T15:00:00.000Z',
    paidStatus: 'paid',
    paidAmount: 999,
  },
];
const ESPERA = {
  id: 'w1',
  clientName: 'Cliente Seis',
  ownerVendor: 'VENDEDOR A',
  createdAt: '2026-12-19T15:00:00.000Z',
  orderNumber: 'ORDEN 7',
  lines: [{ code: 'SKU2', qty: 4, precio: 250 }],
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(AHORA);
});
afterEach(() => vi.useRealTimers());

describe('resultado del tablero', () => {
  const dibujado = () => {
    const p = armar();
    for (const x of PEDIDOS) p.pedidos.set(x.id, x);
    p.espera.set(ESPERA.id, ESPERA);
    p.dibujar();
    return p.html();
  };

  it('el HTML es el mismo de siempre', () => {
    expect(dibujado()).toMatchSnapshot();
  });

  it('cantidad, orden y subtotal de cada columna', () => {
    const columnas = dibujado()
      .split('<div class="planner-col" ')
      .slice(1)
      .map((c) => ({
        columna: c.match(/data-col="(\w+)"/)[1],
        cantidad: Number(c.match(/planner-col-count">(\d+)/)[1]),
        subtotal: c.match(/planner-col-subtotal">([^<]*)/)[1].replace(/\D/g, ''),
        tarjetas: [...c.matchAll(/data-pedido-id="(\w+)"/g)].map((m) => m[1]),
      }));
    expect(columnas).toEqual([
      { columna: 'lista_espera', cantidad: 1, subtotal: '1000', tarjetas: ['w1'] },
      { columna: 'oferta', cantidad: 2, subtotal: '7503', tarjetas: ['o2', 'o1'] },
      { columna: 'ordenes', cantidad: 2, subtotal: '10504', tarjetas: ['s3'] },
      { columna: 'facturar', cantidad: 1, subtotal: '1501', tarjetas: ['f1'] },
      { columna: 'cobrado', cantidad: 1, subtotal: '1234568', tarjetas: ['c1'] },
    ]);
  });
});

describe('fecha y moneda', () => {
  const instante = new Date('2026-03-05T15:00:00.000Z');
  it.each([
    ['texto ISO', instante.toISOString()],
    ['Timestamp', { toDate: () => instante }],
    ['Timestamp sin métodos', { seconds: instante.getTime() / 1000, nanoseconds: 0 }],
    ['número', instante.getTime()],
    ['Date', instante],
  ])('fecha desde %s', (_nombre, valor) => {
    expect(armar().fecha(valor)).toBe(instante.toLocaleDateString('es-AR', FECHA));
  });

  it.each([null, undefined, '', 0, 'no es fecha', {}])('sin fecha válida: %s', (valor) => {
    expect(armar().fecha(valor)).toBe('');
  });

  it.each([0, -1500.4, 0.5, 1234.56, 98765432.1, '2500', null, undefined])('pesos: %s', (v) => {
    expect(armar().pesos(v)).toBe((Number(v) || 0).toLocaleString('es-AR', PESOS));
  });

  it.each([0, 1234.56, 98765432.1])('total de la tarjeta: %s', (paidAmount) => {
    expect(armar().tarjeta({ id: 'x', paidAmount }, 'cobrado')).toContain(
      `planner-card-total">${paidAmount.toLocaleString('es-AR', PESOS)}<`
    );
  });

  it('sin total muestra una raya', () => {
    expect(armar().tarjeta({ id: 'x' }, 'oferta')).toContain('planner-card-total">—<');
  });
});

describe('cuándo se dibuja', () => {
  const ESPERA_MS = 100;
  /** Aviso de Firestore: `cambios` es lo que cambió desde el anterior. */
  const aviso = (docs, cambios = docs.length) => ({
    metadata: {},
    docChanges: () => Array(cambios).fill({}),
    forEach: (f) => docs.forEach((d) => f({ id: d.id, data: () => d })),
  });
  const pasar = () => vi.advanceTimersByTime(ESPERA_MS);
  /** Planner escuchando y con el primer aviso de cada consulta ya dibujado. */
  const enMarcha = (opciones) => {
    const p = armar(opciones);
    p.escuchar();
    p.avisos.pedidos(aviso(PEDIDOS));
    p.avisos.revision_waitlist(aviso([ESPERA]));
    pasar();
    return p;
  };

  it('tres avisos juntos dan un solo dibujo, con lo de los tres', () => {
    const p = armar();
    p.escuchar();
    p.avisos.config({ exists: false });
    p.avisos.pedidos(aviso(PEDIDOS));
    p.avisos.revision_waitlist(aviso([ESPERA]));
    pasar();
    expect(p.dibujos()).toBe(1);
    expect(p.html()).toContain('data-pedido-id="o1"');
    expect(p.html()).toContain('data-pedido-id="w1"');
  });

  it('avisos sin parar no postergan el dibujo', () => {
    const p = armar();
    p.escuchar();
    for (let i = 0; i < 10; i++) {
      p.avisos.pedidos(aviso(PEDIDOS));
      vi.advanceTimersByTime(30);
    }
    expect(p.dibujos()).toBeGreaterThanOrEqual(2);
  });

  it.each(['pedidos', 'revision_waitlist'])(
    '%s: el primer aviso dibuja aunque venga vacío',
    (c) => {
      const p = armar();
      p.escuchar();
      p.avisos[c](aviso([]));
      pasar();
      expect(p.dibujos()).toBe(1);
    }
  );

  it.each([
    ['pedidos', PEDIDOS],
    ['revision_waitlist', [ESPERA]],
  ])('%s: un aviso sin cambios no redibuja y uno con cambios sí', (c, docs) => {
    const p = enMarcha();
    const antes = p.dibujos();
    p.avisos[c](aviso(docs, 0));
    pasar();
    expect(p.dibujos()).toBe(antes);
    p.avisos[c](aviso(docs, 1));
    pasar();
    expect(p.dibujos()).toBe(antes + 1);
  });

  it.each(['pedidos', 'revision_waitlist'])(
    '%s: si la política descartó un aviso, el siguiente dibuja aunque diga sin cambios',
    (c) => {
      let aceptar = true;
      const p = enMarcha({ politica: () => aceptar });
      const antes = p.dibujos();
      const nuevo = { ...(c === 'pedidos' ? PEDIDOS[0] : ESPERA), id: 'nuevo' };
      aceptar = false;
      p.avisos[c](aviso([nuevo], 1));
      pasar();
      expect(p.dibujos()).toBe(antes);
      aceptar = true;
      p.avisos[c](aviso([nuevo], 0));
      pasar();
      expect(p.dibujos()).toBe(antes + 1);
      expect(p.html()).toContain('data-pedido-id="nuevo"');
    }
  );

  it('la política se consulta en todos los avisos, también sin cambios o cerrado', () => {
    const p = enMarcha();
    const consultas = p.window._applyReadPolicyDecision;
    consultas.mockClear();
    p.avisos.pedidos(aviso(PEDIDOS, 0));
    p.cerrar();
    p.avisos.pedidos(aviso(PEDIDOS, 0));
    p.avisos.revision_waitlist(aviso([ESPERA], 0));
    expect(consultas.mock.calls.map((c) => c[0])).toEqual([
      'pedidos',
      'pedidos',
      'revision_waitlist',
    ]);
  });

  it('cerrado no dibuja y al abrir muestra lo último', () => {
    const p = enMarcha({ rol: 'vendedor' });
    p.cerrar();
    const antes = p.dibujos();
    const nuevo = { ...PEDIDOS[0], id: 'nuevo' };
    p.avisos.pedidos(aviso([nuevo], 1));
    p.dibujar();
    pasar();
    expect(p.dibujos()).toBe(antes);
    expect([...p.pedidos.keys()]).toEqual(['nuevo']);
    p.abrir();
    expect(p.dibujos()).toBe(antes + 1);
    expect(p.html()).toContain('data-pedido-id="nuevo"');
    expect(p.html()).not.toContain('data-pedido-id="o1"');
  });

  it('cerrar con un dibujo pendiente lo cancela', () => {
    const p = enMarcha();
    const antes = p.dibujos();
    p.avisos.pedidos(aviso(PEDIDOS, 1));
    p.cerrar();
    pasar();
    expect(p.dibujos()).toBe(antes);
  });

  it('un filtro dibuja en el momento y absorbe el dibujo pendiente', () => {
    const p = enMarcha();
    const antes = p.dibujos();
    p.avisos.pedidos(aviso(PEDIDOS, 1));
    p.dibujar();
    expect(p.dibujos()).toBe(antes + 1);
    pasar();
    expect(p.dibujos()).toBe(antes + 1);
  });

  it('al volver a suscribirse, el primer aviso dibuja otra vez', () => {
    const p = enMarcha();
    const antes = p.dibujos();
    p.suscribirPedidos();
    p.avisos.pedidos(aviso([], 0));
    pasar();
    expect(p.dibujos()).toBe(antes + 1);
    expect(p.pedidos.size).toBe(0);
  });

  it('cuando cambian las altas se vuelve a filtrar la lista de espera', () => {
    const p = enMarcha({ rol: 'vendedor' });
    p.avisos.revision_waitlist(aviso([ESPERA], 0));
    pasar();
    expect(p.espera.size).toBe(0);
    const antes = p.dibujos();
    p.window._waitlistMasterVendor = () => 'V';
    p.window._refilterPlannerWaitlist();
    pasar();
    expect(p.espera.size).toBe(1);
    expect(p.dibujos()).toBe(antes + 1);
  });
});

// Un aviso sin cambios ya no redibuja, así que estos datos tienen que avisar solos.
describe('datos de otras consultas que cambian el tablero', () => {
  /** Corre la función real que escucha la consulta y devuelve lo que llamó. */
  function recibir(funcion, snap, userRole = 'vendedor') {
    const llamadas = [];
    let aviso;
    const q = { doc: () => q, onSnapshot: (f) => (aviso = f) };
    const nada = () => {};
    const entorno = {
      fbDb: { collection: () => q },
      currentUser: { uid: 'u1' },
      userRole,
      document: { getElementById: () => null },
      console: { log: nada, warn: nada },
      window: { _refilterPlannerWaitlist: () => llamadas.push('refiltrar') },
      _plannerPedirDibujo: () => llamadas.push('dibujar'),
      _normalizePriceMap: (x) => x || {},
      _scheduleWaitlistDisponibleRefresh: nada,
      _savePriceCache: nada,
      applyVendorOverridesToPoints: () => llamadas.push('aplicar'),
    };
    const fuente = tramo(`function ${funcion}(`, '\n}\n');
    new Function(
      ...Object.keys(entorno),
      `let unsubPriceList, unsubTemporalPriceList, unsubVendorOverrides;
       let PRICE_LIST_MAP, PRICE_LIST_CURRENCY, PRICE_LIST_UPDATED_AT;
       let TEMPORAL_PRICE_LIST_MAP, TEMPORAL_PRICE_LIST_UPDATED_AT;
       let vendorOverrides, vendorOverridesHistory;
       ${fuente}\n}\n${funcion}();`
    )(...Object.values(entorno));
    aviso(snap);
    return llamadas;
  }

  it.each(['ensurePriceListListener', 'ensureTemporalPriceListListener'])(
    '%s: al llegar precios pide un dibujo',
    (f) => {
      expect(recibir(f, { exists: true, data: () => ({ prices: { SKU1: 10 } }) })).toEqual([
        'dibujar',
      ]);
      expect(recibir(f, { exists: false })).toEqual(['dibujar']);
    }
  );

  it('al reasignar clientes, el vendedor vuelve a filtrar su lista de espera', () => {
    const snap = { forEach: () => {} };
    expect(recibir('ensureVendorOverridesListener', snap)).toEqual(['aplicar', 'refiltrar']);
    expect(recibir('ensureVendorOverridesListener', snap, 'admin')).toEqual(['aplicar']);
  });
});
