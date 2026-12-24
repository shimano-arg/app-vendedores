// Confirmar un pedido y Generar Backorder con la validación de backorder.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { commitPedidoCore } from '../../functions/core/commit-pedido-core.js';
import {
  crearConfirmacion,
  recortarArmadas,
} from '../../src/domains/validar-backorder-confirmar.js';
import * as T from '../../src/pure/backorder-carga-texts.js';
import {
  formatMensajeConCodigo,
  getMensajeParaErrorCode,
  MENSAJES_VENDEDOR,
} from '../../src/pure/mensajes-vendedor.js';
import * as openWaitlists from '../../src/pure/open-waitlists.js';
import { splitPedidoLine } from '../../src/pure/pedido-split.js';
import * as reviewGuardUnify from '../../src/pure/review-guard-unify.js';
import { AHORA, asentar, HACE_UN_MINUTO, makeDb } from '../functions/commit-pedido-db-falsa.js';

const SIN_ORDEN = 'No quedó nada nuevo para cargar. El backorder se actualizó';
const CLAVE = 'C|PROVINCIA|LOCALIDAD|CLIENTE DE EJEMPLO';
const fila = (extra) => ({ sku: 'CANA1', p: 45, w: 0, x: 45, y: 10, libre: 50, ...extra });
const DATOS = {
  clientName: 'CLIENTE DE EJEMPLO',
  repetidos: [fila()],
  otros: [],
  puedeBajar: { CANA1: true },
};
const DECIDIDO = { decisiones: [{ sku: 'CANA1', e: 0, q: 20, xVisto: 45 }], otros: [] };
const VACIA = { version: 1, decisiones: [], otros: [] };
const rechazo = (errorCode, data) => ({ ok: false, errorCode, data });
const GUARDADO = {
  ok: true,
  pedidoId: 'p1',
  lines: [{ sku: 'CANA1', qtyConfirmed: 10, qtyBO: 0 }],
  diffVsClient: null,
};
const HIT = { ...GUARDADO, idempotentHit: true };
const SIN_PEDIDO = { ok: true, pedidoId: null, sinPedido: true };

const pedido = (extra = {}) => ({
  key: CLAVE,
  orderNumber: '801',
  waitlistOrigenId: null,
  source: null,
  condicionPago: 'CONTADO',
  lines: [{ code: 'CANA1', qty: 10, precio: 100 }],
  ...extra,
});
const armada = (code, state, n) => ({ code, state, qty: n, qtyOpen: n });

let deps;
let flujo;
/** Lo que viajó en cada envío: docData se modifica entre intentos. */
let envios;
const responder = (...rs) => {
  const cola = [...rs];
  deps.enviar.mockImplementation(async (doc) => {
    envios.push(structuredClone(doc));
    const r = cola.shift();
    if (r instanceof Error) throw r;
    return r;
  });
};
const distintos = () => new Set(envios.map((e) => e._draftId)).size;

beforeEach(() => {
  let ids = 0;
  envios = [];
  deps = {
    activa: vi.fn(() => true),
    enviar: vi.fn(),
    abrirPantalla: vi.fn(async () => DECIDIDO),
    esperar: vi.fn(),
    avisar: vi.fn(),
    mostrarError: vi.fn(),
    confirmar: vi.fn(() => true),
    recargar: vi.fn(),
    registrarFallo: vi.fn(),
    nuevoId: () => `id${++ids}`,
  };
  flujo = crearConfirmacion(deps);
});

describe('envío', () => {
  it('siempre viaja boCarga, vacío si todavía no se decidió', async () => {
    responder(GUARDADO);
    expect(await flujo.confirmar(pedido())).toMatchObject({
      estado: 'guardado',
      pedidoId: 'p1',
      sinPedido: false,
    });
    expect(envios[0]._boCarga).toEqual(VACIA);
    expect(envios[0]._autoAcceptStockChange).toBeUndefined();
    expect(deps.abrirPantalla).not.toHaveBeenCalled();
    expect(deps.avisar.mock.calls).toEqual([['Pedido confirmado (ORDEN 801)', 5000]]);
  });

  it('REQUIRED abre la pantalla y reenvía lo pedido con el mismo envío', async () => {
    responder(rechazo('BO_DECISION_REQUIRED', DATOS), GUARDADO);
    await flujo.confirmar(pedido());
    expect(deps.abrirPantalla.mock.calls).toEqual([
      [DATOS, { previas: undefined, sinEntrega: false }],
    ]);
    expect(distintos()).toBe(1);
    expect(envios[1]._boCarga).toEqual({ version: 1, ...DECIDIDO });
    expect(envios[1].lines).toEqual(envios[0].lines);
  });

  it('STALE la reabre con los datos nuevos y todo lo decidido', async () => {
    const nuevos = { ...DATOS, skus: ['CANA1'] };
    responder(
      rechazo('BO_DECISION_REQUIRED', DATOS),
      rechazo('BO_DECISION_STALE', nuevos),
      GUARDADO
    );
    await flujo.confirmar(pedido());
    expect(deps.abrirPantalla.mock.calls[1]).toEqual([
      nuevos,
      { previas: DECIDIDO, sinEntrega: false },
    ]);
    expect(distintos()).toBe(1);
  });

  it('dos INVALID seguidos: avisa sin códigos y para', async () => {
    const invalida = rechazo('BO_DECISION_INVALID', DATOS);
    responder(rechazo('BO_DECISION_REQUIRED', DATOS), invalida, invalida);
    expect((await flujo.confirmar(pedido())).estado).toBe('no');
    expect(envios).toHaveLength(3);
    expect(deps.mostrarError.mock.calls).toEqual([[T.FIJOS.noSeGuardo]]);
  });

  it('volver no guarda, no avisa y deja terminar otra vez', async () => {
    deps.abrirPantalla.mockResolvedValueOnce(null);
    const doc = pedido();
    const antes = structuredClone(doc.lines);
    responder(rechazo('BO_DECISION_REQUIRED', DATOS), GUARDADO);
    expect(await flujo.confirmar(doc)).toEqual({ estado: 'no' });
    expect(envios).toHaveLength(1);
    expect(doc.lines).toEqual(antes);
    expect(deps.mostrarError).not.toHaveBeenCalled();
    expect((await flujo.confirmar(pedido())).estado).toBe('guardado');
  });

  it('el aviso de espera no queda puesto mientras se decide', async () => {
    const pasos = [];
    deps.esperar.mockImplementation((t) => pasos.push(t ? 'espera' : 'fin'));
    deps.abrirPantalla.mockImplementation(async () => {
      pasos.push('pantalla');
      return DECIDIDO;
    });
    responder(rechazo('BO_DECISION_REQUIRED', DATOS), GUARDADO);
    await flujo.confirmar(pedido());
    expect(pasos).toEqual(['espera', 'fin', 'pantalla', 'espera', 'fin']);
  });
});

describe('cambió el stock', () => {
  it('aceptar reenvía lo mismo, con lo decidido, y puede volver a preguntar', async () => {
    responder(
      rechazo('BO_DECISION_REQUIRED', DATOS),
      rechazo('STOCK_CHANGED', {}),
      rechazo('BO_DECISION_STALE', DATOS),
      { ...GUARDADO, diffVsClient: { message: '5 unidad(es) pasaron a back order' } }
    );
    await flujo.confirmar(pedido());
    expect(deps.confirmar.mock.calls).toEqual([[MENSAJES_VENDEDOR.STOCK_CHANGED.texto]]);
    expect(envios[2]).toMatchObject({
      _autoAcceptStockChange: true,
      _boCarga: { version: 1, ...DECIDIDO },
    });
    expect(deps.abrirPantalla).toHaveBeenCalledTimes(2);
    expect(distintos()).toBe(1);
    expect(deps.avisar).toHaveBeenLastCalledWith(
      'Pedido confirmado (ORDEN 801). Una parte no tenía stock y quedó en backorder',
      5000
    );
  });

  it('no aceptar no guarda', async () => {
    deps.confirmar.mockReturnValue(false);
    responder(rechazo('STOCK_CHANGED', {}));
    expect(await flujo.confirmar(pedido())).toEqual({ estado: 'no' });
    expect(envios).toHaveLength(1);
    expect(deps.mostrarError).not.toHaveBeenCalled();
  });
});

describe('sin respuesta', () => {
  it.each([
    ['sin conexión', null],
    ['corte sin código', rechazo('INTERNAL')],
    ['contención', rechazo('CONTENTION_RETRY_EXHAUSTED')],
    ['excepción', new Error('TypeError at x')],
  ])('%s: mensaje simple y el próximo intento usa el mismo envío y número', async (_q, r) => {
    responder(r, GUARDADO);
    expect(await flujo.confirmar(pedido({ waitlistOrigenId: 'w1' }))).toEqual({ estado: 'no' });
    expect(deps.mostrarError.mock.calls).toEqual([[T.FIJOS.confirmarSinRespuesta]]);
    const otra = pedido({ orderNumber: '802' });
    expect((await flujo.confirmar(otra)).orderNumber).toBe('801');
    expect(distintos()).toBe(1);
    expect(envios[1]).toMatchObject({ orderNumber: '801', waitlistOrigenId: 'w1' });
    expect(deps.registrarFallo).toHaveBeenCalledTimes(r instanceof Error ? 1 : 0);
  });

  it('ya se había guardado igual: lo dice y sigue', async () => {
    responder(null, HIT);
    await flujo.confirmar(pedido());
    deps.mostrarError.mockClear();
    expect((await flujo.confirmar(pedido())).estado).toBe('guardado');
    expect(deps.avisar).toHaveBeenLastCalledWith(T.yaGuardada('801'), 5000);
    expect(deps.mostrarError).not.toHaveBeenCalled();
  });

  it('ya se había guardado y pasó a SAP: también cuenta como guardado', async () => {
    responder(null, rechazo('PERMISSION_DENIED', { pedidoId: 'p1', sapDocNum: 9 }));
    await flujo.confirmar(pedido());
    expect(await flujo.confirmar(pedido())).toMatchObject({ estado: 'guardado', pedidoId: 'p1' });
  });

  it.each([
    ['pedido', HIT, T.confirmadoConCambios('801')],
    ['solo ajuste', SIN_PEDIDO, T.FIJOS.ajusteConCambios],
  ])('ya se había guardado con otros productos (%s): avisa y conserva', async (_q, r, texto) => {
    responder(null, r, GUARDADO);
    await flujo.confirmar(pedido());
    deps.mostrarError.mockClear();
    const otro = { lines: [{ code: 'CANA1', qty: 12, precio: 100 }] };
    expect((await flujo.confirmar(pedido(otro))).estado).toBe('cambios');
    expect(deps.mostrarError.mock.calls).toEqual([[texto]]);
    // Lo que falte es otro pedido.
    await flujo.confirmar(pedido({ ...otro, orderNumber: '802' }));
    expect(distintos()).toBe(2);
    expect(envios[2].orderNumber).toBe('802');
  });

  it('si solo cambió la entrega, avisa que quedó la anterior', async () => {
    responder(null, HIT);
    await flujo.confirmar(pedido());
    deps.mostrarError.mockClear();
    expect((await flujo.confirmar(pedido({ condicionPago: 'OTRA' }))).estado).toBe('guardado');
    expect(deps.mostrarError.mock.calls).toEqual([[T.FIJOS.datosAnteriores]]);
  });

  it('una pregunta del servidor prueba que el intento anterior no se guardó', async () => {
    responder(null, rechazo('BO_DECISION_REQUIRED', DATOS), SIN_PEDIDO);
    await flujo.confirmar(pedido());
    deps.mostrarError.mockClear();
    const otro = pedido({ lines: [{ code: 'CANA1', qty: 12, precio: 100 }] });
    expect(await flujo.confirmar(otro)).toMatchObject({ estado: 'guardado', sinPedido: true });
    expect(deps.mostrarError).not.toHaveBeenCalled();
  });

  it('la recuperación del mismo intento no habla de repetidos', async () => {
    responder({ ...HIT, _postHocRecovery: true });
    await flujo.confirmar(pedido());
    expect(deps.avisar).toHaveBeenCalledWith('Pedido confirmado (ORDEN 801)', 5000);
  });

  it('un corte por permiso posterior no olvida el envío', async () => {
    responder(null, rechazo('PERMISSION_DENIED'), GUARDADO);
    for (let i = 0; i < 3; i++) await flujo.confirmar(pedido());
    expect(distintos()).toBe(1);
  });

  it('cambiar de usuario lo olvida', async () => {
    responder(null, GUARDADO);
    await flujo.confirmar(pedido());
    flujo.olvidar();
    await flujo.confirmar(pedido());
    expect(distintos()).toBe(2);
  });
});

describe('identidad del envío', () => {
  const otro = { lines: [{ code: 'CANA1', qty: 12, precio: 100 }] };

  it('después de un rechazo: igual usa el mismo, cambiado usa otro', async () => {
    const no = rechazo('CLIENT_HAS_OPEN_WAITLIST');
    responder(no, no, no);
    await flujo.confirmar(pedido());
    await flujo.confirmar(pedido());
    expect(distintos()).toBe(1);
    await flujo.confirmar(pedido(otro));
    expect(distintos()).toBe(2);
    expect(envios[2].orderNumber).toBe('801');
  });

  it('otro cliente u otra orden en espera no reusan un envío sin respuesta', async () => {
    responder(null, null, null);
    await flujo.confirmar(pedido({ waitlistOrigenId: 'w1' }));
    await flujo.confirmar(pedido({ waitlistOrigenId: 'w2' }));
    await flujo.confirmar(pedido({ key: 'C|P|L|OTRO' }));
    expect(distintos()).toBe(3);
  });

  it('después de guardar, lo mismo es otro pedido', async () => {
    responder(GUARDADO, GUARDADO);
    await flujo.confirmar(pedido());
    await flujo.confirmar(pedido());
    expect(distintos()).toBe(2);
  });

  it('el envío no lleva datos del cliente', async () => {
    responder(GUARDADO);
    await flujo.confirmar(pedido());
    expect(envios[0]._draftId).not.toContain('EJEMPLO');
  });
});

describe('rechazos', () => {
  it.each([
    ['CLIENT_HAS_OPEN_WAITLIST', MENSAJES_VENDEDOR.CLIENT_HAS_OPEN_WAITLIST.texto],
    ['TOO_MANY_SKUS', MENSAJES_VENDEDOR.TOO_MANY_SKUS.texto],
    ['ALGO_RARO', T.FIJOS.noSeGuardo],
  ])('%s: texto sin códigos', async (codigo, texto) => {
    responder({ ...rechazo(codigo, { _x: 1 }), message: 'TypeError at x' });
    expect(await flujo.confirmar(pedido())).toEqual({ estado: 'no' });
    expect(deps.mostrarError.mock.calls).toEqual([[texto]]);
    expect(texto).not.toMatch(/técnico|[A-Z]+_[A-Z]+/);
  });

  it('cliente de otra pareja: usa la explicación del servidor', async () => {
    const message = 'Este cliente está asignado a otro vendedor.';
    responder({ ...rechazo('INTERNO_CLIENTE_FUERA_DE_PAREJA'), message });
    await flujo.confirmar(pedido());
    expect(deps.mostrarError.mock.calls).toEqual([[message]]);
  });

  it('versión vieja: ofrece actualizar; si ya hay un cartel, no suma otro', async () => {
    responder(rechazo('VERSION_OLD'), rechazo('VERSION_OLD_CLIENT'));
    await flujo.confirmar(pedido());
    expect(deps.recargar).toHaveBeenCalledTimes(1);
    expect(await flujo.confirmar(pedido())).toEqual({ estado: 'version' });
    expect(deps.mostrarError).not.toHaveBeenCalled();
  });

  it('si falla la pantalla, avisa sin detalles', async () => {
    deps.abrirPantalla.mockRejectedValue(new Error('x is undefined'));
    responder(rechazo('BO_DECISION_REQUIRED', DATOS));
    expect(await flujo.confirmar(pedido())).toEqual({ estado: 'no' });
    expect(deps.mostrarError.mock.calls).toEqual([[T.FIJOS.noSeGuardo]]);
    expect(deps.registrarFallo).toHaveBeenCalledTimes(1);
  });
});

describe('doble toque', () => {
  it('no arranca otra conversación: la misma no dice nada, otra avisa', async () => {
    let soltar;
    const fn = vi.fn(() => new Promise((r) => (soltar = r)));
    const primera = flujo.deAUno('a', fn);
    expect(fn).toHaveBeenCalledTimes(1);
    await flujo.deAUno('a', fn);
    expect(deps.avisar).not.toHaveBeenCalled();
    await flujo.deAUno('b', fn);
    expect(deps.avisar.mock.calls).toEqual([[T.FIJOS.otraEnCurso, 5000]]);
    soltar('listo');
    expect(await primera).toBe('listo');
    const falla = flujo.deAUno('a', async () => {
      throw new Error('x');
    });
    await expect(falla).rejects.toThrow('x');
    expect(await flujo.deAUno('a', async () => 2)).toBe(2);
  });

  it('una confirmación y un backorder a la vez: sigue solo la primera', async () => {
    let soltar;
    deps.enviar.mockReturnValueOnce(new Promise((r) => (soltar = r)));
    const primera = flujo.confirmar(pedido());
    expect(await flujo.confirmar(pedido({ origen: 'manual_backorder' }))).toEqual({
      estado: 'ocupado',
    });
    soltar(GUARDADO);
    expect((await primera).estado).toBe('guardado');
    expect(deps.enviar).toHaveBeenCalledTimes(1);
  });
});

describe('sin pedido', () => {
  it('lo dice con el texto de siempre', async () => {
    responder(rechazo('BO_DECISION_REQUIRED', DATOS), SIN_PEDIDO);
    expect(await flujo.confirmar(pedido())).toMatchObject({
      estado: 'guardado',
      pedidoId: null,
      sinPedido: true,
    });
    expect(deps.avisar).toHaveBeenLastCalledWith(SIN_ORDEN, 5000);
  });
});

describe('Generar Backorder', () => {
  const lineas = [armada('CANA1', 'ASIG', 4), armada('CANA1', 'BO', 6), armada('REEL1', 'BO', 3)];
  const generar = (extra) =>
    pedido({ origen: 'manual_backorder', lines: lineas, linesPrebuilt: lineas, ...extra });
  const decidir = (q) => [{ sku: 'CANA1', e: 0, q, xVisto: 45 }];
  const recortar = (q) =>
    recortarArmadas(lineas, decidir(q), DATOS).map((l) => [l.code, l.state, l.qty, l.qtyOpen]);

  it.each([
    [55, 4, 6],
    [52, 4, 3],
    [49, 4, 0],
    [47, 2, 0],
    [45, 0, 0],
    [20, 0, 0],
  ])('dejar %s: %s asignadas y %s en backorder', (q, asig, bo) => {
    const esperado = [
      ...(asig ? [['CANA1', 'ASIG', asig, asig]] : []),
      ...(bo ? [['CANA1', 'BO', bo, bo]] : []),
      ['REEL1', 'BO', 3, 3],
    ];
    expect(recortar(q)).toEqual(esperado);
  });

  it('no modifica lo armado y reconoce el producto escrito distinto', () => {
    const otras = [armada('cana1 ', 'BO', 10)];
    const r = recortarArmadas(otras, decidir(50), DATOS);
    expect(r).toEqual([{ code: 'cana1 ', state: 'BO', qty: 5, qtyOpen: 5 }]);
    expect(otras[0].qty).toBe(10);
  });

  it('abre sin entrega, rearma desde lo original en cada vuelta y lines no cambia', async () => {
    deps.abrirPantalla
      .mockResolvedValueOnce({ decisiones: decidir(20), otros: [] })
      .mockResolvedValueOnce({ decisiones: decidir(52), otros: [] });
    responder(
      rechazo('BO_DECISION_REQUIRED', DATOS),
      rechazo('BO_DECISION_STALE', DATOS),
      GUARDADO
    );
    await flujo.confirmar(generar());
    expect(deps.abrirPantalla.mock.calls[0][1].sinEntrega).toBe(true);
    expect(envios.map((e) => e.linesPrebuilt.map((l) => l.qty))).toEqual([
      [4, 6, 3],
      [3],
      [4, 3, 3],
    ]);
    for (const e of envios) expect(e.lines).toEqual(lineas);
    expect(distintos()).toBe(1);
    expect(deps.avisar).toHaveBeenLastCalledWith('Backorder guardado (ORDEN 801)', 5000);
  });
});

// ------------------------------------------------- index.html con el servidor real

const HTML = readFileSync('index.html', 'utf8');
const MODAL = readFileSync('src/domains/pedidos-modal.js', 'utf8');
function extraer(desde, hasta = '\n};', texto = HTML) {
  const i = texto.indexOf(desde);
  if (i < 0) throw new Error(`no está en el código: ${desde}`);
  return texto.slice(i, texto.indexOf(hasta, i) + hasta.length);
}
const CODIGO = [
  extraer('window._FALLBACK_LEGACY_NETWORK_CODES = ', ']);'),
  extraer('window._ABORTED_RETRY_CODES = ', ';'),
  extraer('window._ABORTED_RETRY_BACKOFFS_MS = ', ';'),
  extraer('window._tryCommitPedidoCF = async function'),
  extraer('function _deriveLinesFromExistingPedido(', '\n}'),
  extraer('window._gbConfirmar = async function'),
  extraer('window.doConfirmPedido = async function(){\n  try {'),
  extraer('window._doConfirmPedidoImpl = async function'),
  extraer('window._boEntryRenderInline = function'),
  extraer('window._soltarPedidoHeredado = function'),
  extraer('window._soltarOrdenEspera = function'),
  extraer('window._waitlistPasarAPendientesContinuar = function'),
  extraer('window.confirmExcelPedido = function'),
  extraer('window.reviewDejarEnEspera = async function'),
  extraer('window.enviarBorradorAListaEspera = async function'),
  extraer('window.cancelPedido = function', '\n};', MODAL),
  extraer('window._usarBorrador = function'),
  extraer('window._cerrarSinPedido = function'),
  extraer('window.validateReviewAndPasarAPendientes = async function', '\n};', MODAL),
].join('\n');

const bo = (qtyOpen, code = 'CANA1') => ({ code, state: 'BO', qty: qtyOpen, qtyOpen });
const viejo = (mes, lines) => ({
  clientCardCode: 'C100',
  assignedVendorUid: 'vde-1',
  ownerUid: 'otro',
  closedAt: null,
  createdAt: `2026-${mes}-01T00:00:00.000Z`,
  lines,
});

/** Las funciones tal como están en index.html; lo de afuera, simulado. */
function app({
  activa = true,
  sinModulo = false,
  decide = { e: 0, q: 20 },
  equipo = '',
  stock = { CANA1: 50, REEL1: 50 },
  espera = {},
  previo = {},
  lineas = [{ code: 'CANA1', desc: 'Producto', qty: 10, precio: 100 }],
} = {}) {
  const estado = {
    app_config: {
      backorder_carga: { modo: activa ? 'pantalla' : 'apagado' },
      stock_snapshot: {
        updatedAt: HACE_UN_MINUTO,
        source: 'SAP',
        stockSnapshotComplete: true,
        warehouseBreakdownComplete: true,
        warehouseBreakdown: JSON.stringify(
          Object.fromEntries(Object.entries(stock).map(([k, v]) => [k, { 11: v, 12: 0 }]))
        ),
      },
    },
    pedidos: { sep: viejo('09', [bo(30)]), nov: viejo('11', [bo(15)]), ...previo },
    revision_waitlist: espera,
    roles: { 'vde-1': { role: 'vendedor', vendor: 'VDE UNO', internalPartnerUid: 'vdi-1' } },
    client_applications: {
      alta: { status: 'approved', cardCodeSap: 'C100', assignedVendor: 'VDE UNO' },
      alta2: { status: 'approved', cardCodeSap: 'C200', assignedVendor: 'VDE UNO' },
    },
  };
  const previos = Object.keys(estado.pedidos);
  const { fbDb } = makeDb(estado);
  const payloads = [];
  const red = { perder: 0, cortar: 0 };
  const servidor = async (payload) => {
    // Como el SDK: undefined viaja como null.
    const p = JSON.parse(JSON.stringify(payload, (_k, v) => (v === undefined ? null : v)));
    payloads.push(p);
    if (red.cortar > 0) {
      red.cortar--;
      throw Object.assign(new Error('internal'), { code: 'functions/internal' });
    }
    const r = await commitPedidoCore(
      { fbDb, now: () => AHORA, callerRole: 'vendedor', callerUid: 'vde-1' },
      { ...p, ownerUid: 'vde-1', ownerEmail: 'vde@example.com' }
    );
    await asentar();
    if (red.perder > 0) {
      red.perder--;
      throw Object.assign(new Error('internal'), { code: 'functions/internal' });
    }
    return { data: r };
  };
  const borrados = [];
  const campos = {
    'rv-forma-pago': 'CONTADO',
    'rv-forma-entrega': 'SUCURSAL',
    'rv-sucursal-direccion': 'Calle 1',
    'rv-observaciones': 'Llamar antes',
    'cd-mes': '11',
    'cd-anio': '2026',
  };
  const nodos = {};
  const nodo = (id) => {
    nodos[id] ||= {
      value: campos[id] || '',
      style: {},
      classList: { add() {}, remove() {}, contains: () => false },
      focus() {},
    };
    return nodos[id];
  };
  const ctx = {
    document: { getElementById: nodo },
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    APP_VERSION: 'v1600',
    MESES: Array(12).fill('Diciembre'),
    currentUser: { uid: 'vde-1', email: 'vde@example.com' },
    assignedVendor: 'VDE UNO',
    currentOrderKey: CLAVE,
    currentOrderClient: { name: 'CLIENTE DE EJEMPLO' },
    orders: { [CLAVE]: lineas },
    pending: {},
    confirm: vi.fn(() => true),
    alert: vi.fn(),
    firebase: {
      app: () => ({ functions: () => ({ httpsCallable: () => servidor }) }),
      firestore: { FieldValue: { serverTimestamp: () => 'AHORA' } },
    },
    fbDb: {
      collection: (col) => ({
        doc: (id) => ({
          delete: async () => {
            borrados.push(`${col}/${id}`);
            delete estado[col]?.[id];
          },
          update: async (cambios) => void Object.assign(estado[col][id], cambios),
        }),
        add: vi.fn(async () => {}),
        where: (...a) => fbDb.collection(col).where(...a),
      }),
    },
    getActingVendorPartner: () => null,
    clientLocId: () => 'doc-cliente',
    sapGetClienteCode: (nombre) => (nombre === 'OTRO' ? 'C200' : 'C100'),
    reserveNextOrderNumber: vi.fn(async () => '801'),
    _buildClientStockForPayload: () => undefined,
    _enrichPayloadWithClientVendor: (d) => d,
    __phase0: { pure: { splitPedidoLine, openWaitlists, reviewGuardUnify } },
    getStockRealmenteDisponible: (sku) => stock[sku] || 0,
    getStockDisponibleVenta: (sku) => stock[sku] || 0,
    savePending: vi.fn(),
    saveOrders: vi.fn(),
    renderPedidosTab: vi.fn(),
    closeConfirmDialog: vi.fn(),
    closePedidoModal: vi.fn(),
    setPedidoView: vi.fn(),
    openReviewDialog: vi.fn(() => {
      for (const id of Object.keys(nodos)) if (id.startsWith('rv-')) nodos[id].value = '';
    }),
    onFormaPagoChange: vi.fn(),
    onFormaEntregaChange: vi.fn(),
    showSyncTag: vi.fn(),
    logOp: vi.fn(),
    _logCommitCfFallback: vi.fn(),
    _renderConfirmModalBoAbsorbed: vi.fn(),
    // Generar Backorder
    _gbState: {
      cliResolved: {
        nombre: 'CLIENTE DE EJEMPLO',
        cardCode: 'C100',
        provincia: 'P',
        localidad: 'L',
      },
      lines: [{ sku: 'CANA1', qty: 10, precio: 100 }],
    },
    PRODUCTS: [
      { code: 'CANA1', desc: 'Producto' },
      { code: 'REEL1', desc: 'Otro' },
    ],
    _cpstFmt: (n) => `$${n}`,
    closeGenerarBackorderModal: vi.fn(),
    renderBackordersTab: vi.fn(),
    // Armar, reemplazar o dejar el borrador
    _pendingWaitlistDelete: null,
    revisionWaitlist: Object.entries(espera).map(([id, w]) => ({ _id: id, ...w })),
    _wcardCurrent: null,
    _updateWaitlistBadge: vi.fn(),
    _renderWaitlistSidebar: vi.fn(),
    _excelPedidoParsed: null,
    orderKey: (nombre, prov, loc, tipo) => `${tipo}|${prov}|${loc}|${nombre}`,
    showReviewError: vi.fn(),
    getDefaultPrice: () => 100,
    closeWaitlistCardModal() {},
    closeWaitlistModal() {},
    closeExcelPedidoModal() {},
    closeReviewDialog() {},
    _revisionCanUse: () => true,
    _saveDefaultDeliveryFromWaitlist() {},
    _guardarCargaEspera: vi.fn(async () => ({ aviso: 'listo' })),
  };
  ctx.window = ctx;
  vm.runInNewContext(CODIGO, ctx);
  let ids = 0;
  const pantalla = vi.fn(async (data) =>
    decide
      ? {
          decisiones: data.repetidos.map((f) => ({ sku: f.sku, xVisto: f.x, ...decide })),
          otros: [],
        }
      : null
  );
  const errores = vi.fn();
  if (!sinModulo) {
    ctx._confirmacionBackorder = crearConfirmacion({
      activa: () => activa,
      enviar: (d) => ctx._tryCommitPedidoCF(d),
      abrirPantalla: pantalla,
      esperar: () => {},
      avisar: ctx.showSyncTag,
      mostrarError: errores,
      confirmar: ctx.confirm,
      recargar: () => {},
      registrarFallo: vi.fn(),
      nuevoId: () => `${equipo}id${++ids}`,
    });
  }
  return {
    ctx,
    estado,
    payloads,
    red,
    borrados,
    pantalla,
    errores,
    campos: nodos,
    quedan: (sku = 'CANA1') =>
      Object.values(estado.pedidos)
        .flatMap((p) => p.lines)
        .filter((l) => l.state === 'BO' && l.code === sku)
        .reduce((s, l) => s + l.qtyOpen, 0),
    nuevos: () =>
      Object.entries(estado.pedidos)
        .filter(([id]) => !previos.includes(id))
        .map(([, p]) => p.lines.map((l) => [l.code, l.state, l.qty])),
  };
}

describe('confirmar en index.html con el servidor real', () => {
  it('45 + 10 que quedan en 20: sin pedido, borrador limpio y nada en Pendientes', async () => {
    const a = app();
    await a.ctx.doConfirmPedido();
    expect(a.pantalla.mock.calls[0][0].repetidos[0]).toMatchObject({ x: 45, y: 10 });
    expect(a.quedan()).toBe(20);
    expect(a.nuevos()).toEqual([]);
    expect(a.ctx.orders).toEqual({});
    expect(a.ctx.pending).toEqual({});
    expect(a.ctx.setPedidoView).not.toHaveBeenCalled();
    expect(a.ctx.closePedidoModal).toHaveBeenCalled();
    expect(a.ctx.showSyncTag).toHaveBeenLastCalledWith(SIN_ORDEN, 5000);
    expect(a.ctx._pendingPedidoOrderNumber).toBeNull();
    expect(a.ctx.alert).not.toHaveBeenCalled();
  });

  it('entregar 10 y dejar 35: confirma 10 y lo pedido viaja sin restar', async () => {
    const a = app({ decide: { e: 10, q: 35 } });
    await a.ctx.doConfirmPedido();
    expect(a.nuevos()).toEqual([[['CANA1', 'confirmed', 10]]]);
    expect(a.quedan()).toBe(35);
    expect(a.payloads.map((p) => p.lines.map((l) => l.cantidad))).toEqual([[10], [10]]);
    expect(a.payloads.map((p) => p.boCarga.decisiones.length)).toEqual([0, 1]);
    expect(new Set(a.payloads.map((p) => p.draftId)).size).toBe(1);
    // La lista la trae el listener: una copia local diría cantidades no guardadas.
    expect(a.ctx.pending).toEqual({});
    expect(a.ctx.orders).toEqual({});
    expect(a.ctx.setPedidoView).toHaveBeenCalledWith('pendientes');
  });

  it('volver deja todo como estaba y reabre Revisar con lo elegido', async () => {
    const a = app({ decide: null });
    const antes = JSON.stringify(a.estado.pedidos);
    await a.ctx.doConfirmPedido();
    expect(JSON.stringify(a.estado.pedidos)).toBe(antes);
    expect(a.ctx.orders[CLAVE]).toHaveLength(1);
    expect(a.ctx.openReviewDialog).toHaveBeenCalledWith('crear');
    expect(a.campos['rv-forma-pago'].value).toBe('CONTADO');
    expect(a.campos['rv-sucursal-direccion'].value).toBe('Calle 1');
    expect(a.campos['rv-observaciones'].value).toBe('Llamar antes');
    expect(a.ctx.closePedidoModal).not.toHaveBeenCalled();
  });

  it('se guardó y se perdió la respuesta: repetir no duplica ni ajusta dos veces', async () => {
    const a = app({ decide: { e: 10, q: 35 } });
    const decidir = a.pantalla.getMockImplementation();
    a.pantalla.mockImplementation(async (d) => {
      a.red.perder = 1;
      return decidir(d);
    });
    await a.ctx.doConfirmPedido();
    expect(a.errores.mock.calls).toEqual([[T.FIJOS.confirmarSinRespuesta]]);
    expect(a.ctx.orders[CLAVE]).toHaveLength(1);
    await a.ctx.doConfirmPedido();
    expect(a.nuevos()).toHaveLength(1);
    expect(a.quedan()).toBe(35);
    expect(a.ctx.orders).toEqual({});
    expect(new Set(a.payloads.map((p) => p.draftId)).size).toBe(1);
  });

  it('orden en espera: las asignadas no cuentan como nuevas y la orden se cierra', async () => {
    const asig = { ...bo(5), state: 'ASIG', asigAt: '2026-12-14T00:00:00.000Z' };
    const a = app({
      decide: { e: 0, q: 55 },
      previo: { oct: viejo('10', [asig]) },
      espera: {
        w1: { clientCardCode: 'C100', ownerUid: 'vde-1', stage: 'pending', items: [] },
      },
      // La pantalla parte el renglón según el stock; al servidor va entero.
      stock: { CANA1: 5 },
      lineas: [
        {
          code: 'CANA1',
          qty: 15,
          precio: 100,
          origen: 'stock-asignado',
          asigRefs: [{ pedidoId: 'oct', lineIndex: 0, sku: 'CANA1', qtyAsignada: 5 }],
        },
      ],
    });
    Object.assign(a.ctx, {
      _pendingPedidoWaitlistId: 'w1',
      _pendingPedidoOrderNumber: 700,
      _pendingPedidoKey: CLAVE,
    });
    await a.ctx.doConfirmPedido();
    expect(a.pantalla.mock.calls[0][0].repetidos[0]).toMatchObject({ x: 45, y: 10 });
    expect(a.nuevos()).toEqual([
      [
        ['CANA1', 'confirmed', 5],
        ['CANA1', 'BO', 10],
      ],
    ]);
    expect(a.borrados).toEqual(['revision_waitlist/w1']);
    expect(a.ctx._pendingPedidoWaitlistId).toBeNull();
  });

  it('no usa la orden en espera de otro pedido que no se terminó', async () => {
    const a = app({ decide: { e: 10, q: 35 } });
    Object.assign(a.ctx, {
      _pendingPedidoWaitlistId: 'w-ajena',
      _pendingPedidoOrderNumber: 700,
      _pendingPedidoKey: 'C|P|L|OTRO CLIENTE',
    });
    await a.ctx.doConfirmPedido();
    expect(a.payloads[0]).toMatchObject({ waitlistOrigenId: null, orderNumber: '801' });
    expect(a.borrados).toEqual([]);
  });

  it('doble toque mientras reserva el número: un solo pedido', async () => {
    const a = app({ decide: { e: 10, q: 35 } });
    await Promise.all([a.ctx.doConfirmPedido(), a.ctx.doConfirmPedido()]);
    expect(a.nuevos()).toHaveLength(1);
    expect(a.ctx.reserveNextOrderNumber).toHaveBeenCalledTimes(1);
    expect(a.ctx.confirm).toHaveBeenCalledTimes(1);
  });

  it('la fila roja vieja no corre ni viaja', async () => {
    const a = app({ decide: { e: 10, q: 35 } });
    a.ctx._pendingPedidoWaitlistId = 'w1';
    a.ctx._boEntryState = new Map([
      ['w1', [{ sku: 'CANA1', resolved: null, cantidadBoPrevia: 45 }]],
    ]);
    a.ctx._boEntryGetState = vi.fn(() => []);
    a.ctx._boEntryRenderInline({ _id: 'w1' });
    expect(a.ctx._boEntryGetState).not.toHaveBeenCalled();
    await a.ctx.doConfirmPedido();
    expect(a.nuevos()).toHaveLength(1);
    for (const p of a.payloads) expect(p.lines[0]).not.toHaveProperty('boEntryResolved');
  });

  it('un error inesperado no muestra códigos', async () => {
    const a = app();
    a.ctx.getActingVendorPartner = () => {
      throw new TypeError('x is undefined');
    };
    await a.ctx.doConfirmPedido();
    expect(a.ctx.alert).toHaveBeenCalledTimes(1);
    expect(a.ctx.alert.mock.calls[0][0]).not.toMatch(/técnico|undefined/);
  });
});

describe('Generar Backorder en index.html con el servidor real', () => {
  const abrir = (opts) => app({ stock: { CANA1: 4, REEL1: 0 }, ...opts });

  it('dejar 52: los renglones suman 7, las asignadas primero', async () => {
    const a = abrir({ decide: { e: 0, q: 52 } });
    await a.ctx._gbConfirmar();
    expect(a.pantalla.mock.calls[0][1].sinEntrega).toBe(true);
    expect(a.nuevos()).toEqual([
      [
        ['CANA1', 'ASIG', 4],
        ['CANA1', 'BO', 3],
      ],
    ]);
    expect(a.ctx.closeGenerarBackorderModal).toHaveBeenCalled();
    expect(a.ctx.alert).not.toHaveBeenCalled();
    expect(a.ctx.logOp.mock.calls).toEqual([
      [
        'manual_backorder_create',
        expect.stringContaining('pedidos/auto-'),
        'CLIENTE DE EJEMPLO',
        expect.objectContaining({ skus: 1, unidades: 7, totalArs: 700, asigU: 4, boU: 3 }),
      ],
    ]);
  });

  it('lo no repetido entra igual aunque del repetido no quede nada', async () => {
    const a = abrir({ decide: { e: 0, q: 20 } });
    a.ctx._gbState.lines.push({ sku: 'REEL1', qty: 3, precio: 50 });
    await a.ctx._gbConfirmar();
    expect(a.nuevos()).toEqual([[['REEL1', 'BO', 3]]]);
    expect(a.quedan()).toBe(20);
  });

  it('no queda nada nuevo: ajusta, no registra un pedido y cierra', async () => {
    const a = abrir({ decide: { e: 0, q: 20 } });
    await a.ctx._gbConfirmar();
    expect(a.nuevos()).toEqual([]);
    expect(a.quedan()).toBe(20);
    expect(a.ctx.logOp).not.toHaveBeenCalled();
    expect(a.ctx.showSyncTag).toHaveBeenLastCalledWith(SIN_ORDEN, 5000);
    expect(a.ctx.closeGenerarBackorderModal).toHaveBeenCalled();
  });

  it('volver: el formulario queda abierto y el botón vuelve', async () => {
    const a = abrir({ decide: null });
    await a.ctx._gbConfirmar();
    expect(a.nuevos()).toEqual([]);
    expect(a.ctx.closeGenerarBackorderModal).not.toHaveBeenCalled();
    expect(a.campos['gb-confirm-btn']).toMatchObject({
      disabled: false,
      textContent: 'Guardar Backorder',
    });
    expect(a.ctx.alert).not.toHaveBeenCalled();
  });

  it('si falla antes de enviar, avisa sin detalles', async () => {
    const a = abrir();
    a.ctx.reserveNextOrderNumber = async () => {
      throw new Error('TypeError at x');
    };
    await a.ctx._gbConfirmar();
    expect(a.ctx.alert).not.toHaveBeenCalled();
    expect(a.errores.mock.calls).toEqual([[T.FIJOS.noSeGuardo]]);
  });
});

describe('apagado, o sin la lógica nueva en el bundle: como hoy', () => {
  it.each([[{ activa: false }], [{ activa: false, sinModulo: true }]])('%o', async (opts) => {
    const a = app(opts);
    a.ctx._pendingPedidoWaitlistId = 'w1';
    a.ctx._boEntryState = new Map([
      ['w1', [{ sku: 'CANA1', resolved: 'same', cantidadBoPrevia: 45 }]],
    ]);
    await a.ctx.doConfirmPedido();
    expect(a.payloads).toHaveLength(1);
    expect(a.payloads[0]).not.toHaveProperty('boCarga');
    expect(a.payloads[0].draftId).toBe(`${CLAVE}|801`);
    expect(a.payloads[0].lines[0]).toMatchObject({ boEntryResolved: 'same', boEntryPrevio: 45 });
    expect(a.ctx.pending[CLAVE]).toHaveLength(1);
    expect(a.ctx.pending[CLAVE][0].lines.map((l) => l.qty)).toEqual([10]);
    expect(a.pantalla).not.toHaveBeenCalled();

    const g = app(opts);
    await g.ctx._gbConfirmar();
    expect(g.payloads[0]).not.toHaveProperty('boCarga');
    expect(g.payloads[0].draftId).toMatch(/^manual-backorder\|801\|\d+$/);
    expect(g.ctx.alert.mock.calls[0][0]).toContain('1 SKU(s) · 10 unidades');
  });

  it('apagado, sin conexión: mismo cartel y mismo reinicio', async () => {
    const a = app({ activa: false });
    a.ctx._tryCommitPedidoCF = async () => null;
    await a.ctx.doConfirmPedido();
    expect(a.ctx.alert.mock.calls[0][0]).toContain('No se pudo contactar al servidor');
    expect(a.ctx._pendingPedidoOrderNumber).toBeNull();
    expect(a.ctx.openReviewDialog).not.toHaveBeenCalled();
  });
});

describe('Generar Backorder desde una orden en espera', () => {
  const correr = async (activa) => {
    vi.useFakeTimers();
    const borrar = vi.fn(async () => {});
    const ctx = {
      console: { warn() {} },
      setTimeout,
      document: { getElementById: () => null },
      confirm: () => true,
      _wcardCurrent: { _id: 'w1', items: [{ code: 'CANA1', qty: 1 }] },
      _waitlistPasarAPendientesContinuar() {},
      doConfirmPedido: vi.fn(),
      fbDb: { collection: () => ({ doc: () => ({ delete: borrar }) }) },
      _confirmacionBackorder: { activa: () => activa },
    };
    ctx.window = ctx;
    vm.runInNewContext(extraer('window.waitlistGenerarBackorder = async function'), ctx);
    await ctx.waitlistGenerarBackorder();
    vi.advanceTimersByTime(1000);
    vi.useRealTimers();
    expect(ctx.doConfirmPedido).toHaveBeenCalledTimes(1);
    return borrar.mock.calls.length;
  };

  it('si la orden ya se está enviando, no confirma', async () => {
    const ctx = {
      confirm: () => true,
      _wcardCurrent: { _id: 'w1', items: [{ code: 'CANA1', qty: 1 }] },
      _waitlistPasarAPendientesContinuar: () => false,
      doConfirmPedido: vi.fn(),
      document: { getElementById: () => null },
    };
    ctx.window = ctx;
    vm.runInNewContext(extraer('window.waitlistGenerarBackorder = async function'), ctx);
    await ctx.waitlistGenerarBackorder();
    expect(ctx.doConfirmPedido).not.toHaveBeenCalled();
  });

  it('con la validación no borra la orden por su cuenta: puede volver sin guardar', async () => {
    expect(await correr(true)).toBe(0);
    expect(await correr(false)).toBe(1);
  });
});

describe('la orden en espera es del borrador que salió de ella', () => {
  const REEL = { code: 'REEL1', desc: 'Otro', qty: 8 };
  const CANA = { code: 'CANA1', desc: 'Producto', qty: 10, precio: 100 };
  const orden = (items = [REEL]) => ({
    clientName: 'CLIENTE DE EJEMPLO',
    clientCardCode: 'C100',
    clientProvince: 'PROVINCIA',
    clientLocality: 'LOCALIDAD',
    ownerUid: 'vde-1',
    stage: 'pending',
    orderNumber: 700,
    items,
  });
  /** La ORDEN 700 ya pasada a Pendientes, sin confirmar. */
  const conOrden = (opts = {}) => {
    const w1 = orden(opts.items);
    const a = app({ decide: { e: 10, q: 35 }, ...opts, espera: { w1 } });
    a.ctx._waitlistPasarAPendientesContinuar({ _id: 'w1', ...w1 });
    a.ctx.openReviewDialog.mockClear();
    a.w1 = () => a.estado.revision_waitlist.w1;
    a.directo = (...lines) => {
      a.ctx.currentOrderKey = CLAVE;
      a.ctx.currentOrderClient = { name: 'CLIENTE DE EJEMPLO' };
      a.ctx.orders[CLAVE] = lines;
    };
    a.intacta = () => {
      expect(a.w1()).toMatchObject({ stage: 'pending', items: [REEL] });
      expect(a.borrados).toEqual([]);
    };
    return a;
  };

  it('corte, y el borrador se cambia por otro del mismo cliente: la orden queda', async () => {
    const a = conOrden();
    a.red.cortar = 1;
    await a.ctx.doConfirmPedido();
    a.ctx.cancelPedido();
    expect(a.ctx._pendingPedidoWaitlistId).toBeNull();
    a.directo(CANA);
    await a.ctx.doConfirmPedido();
    expect(a.payloads.at(-1)).toMatchObject({ waitlistOrigenId: null, orderNumber: '801' });
    a.intacta();
    // El servidor no deja confirmar aparte con una orden abierta: pide unificar.
    expect(a.nuevos()).toEqual([]);
    expect(a.errores).toHaveBeenLastCalledWith(MENSAJES_VENDEDOR.CLIENT_HAS_OPEN_WAITLIST.texto);
  });

  it('corte, y se cambian todos los productos sin cancelar: no la usa y lo dice', async () => {
    const a = conOrden();
    a.directo(CANA);
    await a.ctx.doConfirmPedido();
    expect(a.payloads[0]).toMatchObject({ waitlistOrigenId: null, orderNumber: '801' });
    expect(a.errores.mock.calls[0]).toEqual([T.ordenSigueEnEspera(700)]);
    a.intacta();
  });

  it('el envío recordado tampoco la lleva si ya no tiene ninguno de sus productos', async () => {
    const a = conOrden();
    a.red.cortar = 1;
    await a.ctx.doConfirmPedido();
    // Confirmar otro cliente en el medio soltó lo heredado.
    a.ctx._pendingPedidoWaitlistId = null;
    a.ctx._pendingPedidoOrderNumber = null;
    a.directo(CANA);
    await a.ctx.doConfirmPedido();
    expect(a.payloads.at(-1).waitlistOrigenId).toBeNull();
    a.intacta();
  });

  it('volver de la pantalla y empezar un pedido directo: no la usa', async () => {
    const a = conOrden({ items: [{ ...REEL }, { ...CANA }], decide: null });
    await a.ctx.doConfirmPedido();
    expect(a.ctx._pendingPedidoWaitlistId).toBe('w1');
    a.ctx.cancelPedido();
    a.directo({ ...CANA, qty: 2 });
    await a.ctx.doConfirmPedido();
    expect(a.payloads.at(-1).waitlistOrigenId).toBeNull();
    expect(a.w1().stage).toBe('pending');
    expect(a.borrados).toEqual([]);
  });

  it('un corte y repetir el mismo borrador: sigue siendo la misma orden', async () => {
    const a = conOrden();
    a.red.cortar = 1;
    await a.ctx.doConfirmPedido();
    expect(a.ctx._pendingPedidoWaitlistId).toBe('w1');
    await a.ctx.doConfirmPedido();
    expect(a.payloads.map((p) => [p.waitlistOrigenId, p.orderNumber])).toEqual([
      ['w1', 700],
      ['w1', 700],
    ]);
    expect(a.nuevos()).toEqual([[['REEL1', 'confirmed', 8]]]);
    expect(a.w1()).toBeUndefined();
  });

  it('sacar solo una parte de los productos: se cierra como hoy', async () => {
    const a = conOrden({ items: [{ ...REEL }, { ...CANA }] });
    a.ctx.orders[CLAVE] = a.ctx.orders[CLAVE].filter((l) => l.code === 'REEL1');
    await a.ctx.doConfirmPedido();
    expect(a.nuevos()).toEqual([[['REEL1', 'confirmed', 8]]]);
    expect(a.w1()).toBeUndefined();
    expect(a.errores).not.toHaveBeenCalled();
  });

  it('se había guardado sin respuesta y se canceló: otro pedido avisa antes de cargar', async () => {
    const a = conOrden();
    a.red.perder = 1;
    await a.ctx.doConfirmPedido();
    a.ctx.cancelPedido();
    a.directo(CANA);
    await a.ctx.doConfirmPedido();
    expect(a.errores).toHaveBeenLastCalledWith(T.confirmadoConCambios(700));
    expect(a.nuevos()).toHaveLength(1);
    expect(a.ctx.orders[CLAVE]).toHaveLength(1);
    await a.ctx.doConfirmPedido();
    expect(a.nuevos()).toEqual([[['REEL1', 'confirmed', 8]], [['CANA1', 'confirmed', 10]]]);
  });

  it('se había guardado sin respuesta y se vuelve a cargar lo mismo: no se duplica', async () => {
    const a = conOrden();
    a.red.perder = 1;
    await a.ctx.doConfirmPedido();
    a.ctx.cancelPedido();
    a.directo({ ...REEL, precio: 100 });
    await a.ctx.doConfirmPedido();
    expect(a.nuevos()).toHaveLength(1);
    expect(a.ctx.showSyncTag).toHaveBeenLastCalledWith(T.yaGuardada(700), 5000);
    expect(a.ctx.orders).toEqual({});
  });

  it('cargar un Excel encima la suelta', () => {
    const a = conOrden();
    a.ctx._excelPedidoParsed = [{ code: 'CANA1', desc: 'Producto', qty: 10 }];
    a.ctx.confirmExcelPedido();
    expect(a.ctx.orders[CLAVE].map((l) => l.code)).toEqual(['CANA1']);
    expect(a.ctx._pendingPedidoWaitlistId).toBeNull();
    expect(a.ctx._pendingPedidoOrderNumber).toBeNull();
  });

  describe.each(['reviewDejarEnEspera', 'enviarBorradorAListaEspera'])('%s', (nombre) => {
    it('la suelta', async () => {
      const a = conOrden();
      await a.ctx[nombre]();
      expect(a.ctx._guardarCargaEspera).toHaveBeenCalledTimes(1);
      expect(a.ctx._pendingPedidoWaitlistId).toBeNull();
    });

    it('si pudo haberse guardado como pedido, pregunta antes', async () => {
      const a = conOrden();
      a.red.perder = 1;
      await a.ctx.doConfirmPedido();
      a.ctx.confirm.mockReset().mockReturnValue(false);
      await a.ctx[nombre]();
      expect(a.ctx.confirm.mock.calls).toEqual([[T.FIJOS.esperaDudosa]]);
      expect(a.ctx._guardarCargaEspera).not.toHaveBeenCalled();
      expect(a.ctx.orders[CLAVE]).toHaveLength(1);
    });
  });

  it('un intento frenado en otro cliente no la suelta; uno confirmado sí', async () => {
    const a = conOrden();
    const OTRA = 'C|P|L|OTRO';
    a.ctx.orders[OTRA] = [CANA];
    a.ctx.currentOrderKey = OTRA;
    const pago = a.ctx.document.getElementById('rv-forma-pago');
    pago.value = '';
    await a.ctx.doConfirmPedido();
    expect(a.ctx._pendingPedidoWaitlistId).toBe('w1');
    pago.value = 'CONTADO';
    a.ctx.confirm.mockReturnValueOnce(false);
    await a.ctx.doConfirmPedido();
    expect(a.ctx._pendingPedidoWaitlistId).toBe('w1');
    expect(a.ctx._pendingPedidoOrderNumber).toBe(700);
    expect(a.payloads).toEqual([]);
    await a.ctx.doConfirmPedido();
    expect(a.payloads[0].waitlistOrigenId).toBeNull();
  });

  it('cambiar de pedido mientras se reserva: no pisa el número del otro y avisa', async () => {
    const a = app();
    let soltar;
    a.ctx.reserveNextOrderNumber = () => new Promise((r) => (soltar = r));
    const primera = a.ctx.doConfirmPedido();
    a.ctx.orderKey = () => 'C|P|L|OTRO';
    a.ctx._waitlistPasarAPendientesContinuar({ _id: 'w1', ...orden() });
    soltar('801');
    await primera;
    expect(a.ctx._pendingPedidoOrderNumber).toBe(700);
    expect(a.payloads).toEqual([]);
    expect(a.ctx.showSyncTag).toHaveBeenLastCalledWith(T.FIJOS.cambioDePedido, 5000);
  });

  it('apagado: nada de esto corre', async () => {
    const a = conOrden({ activa: false });
    a.ctx.cancelPedido();
    expect(a.ctx._pendingPedidoWaitlistId).toBe('w1');
    a.directo(CANA);
    await a.ctx.doConfirmPedido();
    expect(a.payloads[0]).toMatchObject({ waitlistOrigenId: 'w1', orderNumber: 700 });
    expect(a.errores).not.toHaveBeenCalled();
  });
});

describe('un intento anterior que llega tarde', () => {
  it('se guardó después de una pregunta: avisa y conserva lo cambiado', async () => {
    responder(null, rechazo('BO_DECISION_REQUIRED', DATOS), HIT);
    await flujo.confirmar(pedido());
    deps.mostrarError.mockClear();
    const otro = pedido({ lines: [{ code: 'CANA1', qty: 12, precio: 100 }] });
    expect((await flujo.confirmar(otro)).estado).toBe('cambios');
    expect(deps.mostrarError.mock.calls).toEqual([[T.confirmadoConCambios('801')]]);
  });

  it('después de volver de la pantalla, uno cambiado sigue siendo el mismo envío', async () => {
    deps.abrirPantalla.mockResolvedValueOnce(null);
    responder(null, rechazo('BO_DECISION_REQUIRED', DATOS), HIT);
    await flujo.confirmar(pedido());
    await flujo.confirmar(pedido());
    const otro = pedido({ lines: [{ code: 'CANA1', qty: 12, precio: 100 }] });
    expect((await flujo.confirmar(otro)).estado).toBe('cambios');
    expect(distintos()).toBe(1);
  });
});

it('Generar Backorder ya guardado con otros productos: registra el guardado una vez', async () => {
  const a = app({ stock: { CANA1: 4, REEL1: 0 }, decide: { e: 0, q: 52 } });
  const decidir = a.pantalla.getMockImplementation();
  a.pantalla.mockImplementationOnce(async (d) => {
    a.red.perder = 1;
    return decidir(d);
  });
  await a.ctx._gbConfirmar();
  expect(a.ctx.logOp).not.toHaveBeenCalled();
  a.ctx._gbState.lines = [{ sku: 'CANA1', qty: 12, precio: 100 }];
  await a.ctx._gbConfirmar();
  expect(a.errores).toHaveBeenLastCalledWith(T.confirmadoConCambios('801'));
  expect(a.ctx.logOp).toHaveBeenCalledTimes(1);
  expect(a.ctx.logOp.mock.calls[0][3]).toMatchObject({ unidades: 7, asigU: 4, boU: 3 });
  // Los precios del formulario son de lo que se cargó después.
  expect(a.ctx.logOp.mock.calls[0][3]).not.toHaveProperty('totalArs');
  expect(a.ctx.closeGenerarBackorderModal).not.toHaveBeenCalled();
});

describe('una orden en espera por borrador', () => {
  const PROCESADA = 'borrada';
  const A = 'C|PROVINCIA|LOCALIDAD|CLIENTE DE EJEMPLO';
  const B = 'C|P|L|OTRO';
  const REEL = { code: 'REEL1', desc: 'Otro', qty: 8 };
  const CANA = { code: 'CANA1', desc: 'Producto', qty: 5, precio: 100 };
  const W1 = {
    clientName: 'CLIENTE DE EJEMPLO',
    clientProvince: 'PROVINCIA',
    clientLocality: 'LOCALIDAD',
    clientCardCode: 'C100',
    ownerUid: 'vde-1',
    stage: 'pending',
    orderNumber: 700,
    items: [REEL],
  };
  const W2 = {
    ...W1,
    clientName: 'OTRO',
    clientProvince: 'P',
    clientLocality: 'L',
    clientCardCode: 'C200',
    orderNumber: 710,
    items: [CANA],
  };
  const dos = (opts) => {
    const a = app({ espera: { w1: structuredClone(W1), w2: structuredClone(W2) }, ...opts });
    let confirmando;
    const real = a.ctx.doConfirmPedido;
    a.ctx.doConfirmPedido = () => {
      confirmando = real();
      return confirmando;
    };
    a.pasar = (id) =>
      a.ctx._waitlistPasarAPendientesContinuar({ _id: id, ...a.estado.revision_waitlist[id] });
    a.abrir = (clave) => {
      a.ctx.currentOrderKey = clave;
      a.ctx.currentOrderClient = { name: clave.split('|')[3] };
      for (const [id, v] of [
        ['rv-forma-pago', 'CONTADO'],
        ['rv-forma-entrega', 'SUCURSAL'],
        ['rv-sucursal-direccion', 'Calle 1'],
      ]) {
        a.ctx.document.getElementById(id).value = v;
      }
    };
    /** Revisar y Pasar a Pendientes, como el usuario; si unifica, hay que repetirlo. */
    a.revisar = async (clave) => {
      a.abrir(clave);
      confirmando = null;
      await a.ctx.validateReviewAndPasarAPendientes();
      await confirmando;
    };
    a.hasta = async (clave) => {
      for (let i = 0; i < 2 && a.ctx.orders[clave]; i++) await a.revisar(clave);
    };
    a.etapa = (id) => {
      const w = a.estado.revision_waitlist[id];
      return w ? (w.closedReason ?? 'abierta') : PROCESADA;
    };
    return a;
  };

  it('A desde su orden, B directo, y A: se guardan 8 y se cierra solo la de A', async () => {
    const a = dos({ espera: { w1: structuredClone(W1) } });
    a.pasar('w1');
    a.ctx.orders[B] = [CANA];
    await a.hasta(B);
    expect(a.payloads.at(-1).waitlistOrigenId).toBeNull();
    expect(a.etapa('w1')).toBe('abierta');
    await a.hasta(A);
    expect(a.nuevos()).toEqual([[['CANA1', 'confirmed', 5]], [['REEL1', 'confirmed', 8]]]);
    expect(a.payloads.at(-1)).toMatchObject({ waitlistOrigenId: 'w1', orderNumber: 700 });
    expect(a.etapa('w1')).toBe(PROCESADA);
  });

  it('A y B desde sus órdenes: cada uno cierra la suya', async () => {
    const a = dos();
    a.pasar('w1');
    a.pasar('w2');
    await a.hasta(B);
    expect([a.etapa('w1'), a.etapa('w2')]).toEqual(['abierta', PROCESADA]);
    await a.hasta(A);
    expect(a.nuevos()).toEqual([[['CANA1', 'confirmed', 5]], [['REEL1', 'confirmed', 8]]]);
    expect(a.payloads.map((p) => [p.waitlistOrigenId, p.orderNumber])).toEqual([
      ['w2', 710],
      ['w1', 700],
    ]);
    expect(a.etapa('w1')).toBe(PROCESADA);
  });

  it('reabrir A varias veces, con B en el medio, no ofrece unificar ni suma', async () => {
    const a = dos();
    a.pasar('w1');
    a.pasar('w2');
    a.ctx.confirm.mockImplementation((t) => !t.startsWith('Confirmar pedido'));
    for (const clave of [A, B, A, A, B, A]) await a.revisar(clave);
    expect(a.payloads).toEqual([]);
    expect(a.ctx.orders[A].map((l) => l.qty)).toEqual([8]);
    a.ctx.confirm.mockReturnValue(true).mockImplementation(() => true);
    await a.revisar(A);
    expect(a.nuevos()).toEqual([[['REEL1', 'confirmed', 8]]]);
    expect([a.etapa('w1'), a.etapa('w2')]).toEqual([PROCESADA, 'abierta']);
  });

  it('cancelar B suelta solo la suya', async () => {
    const a = dos();
    a.pasar('w1');
    a.pasar('w2');
    a.ctx.cancelPedido();
    await a.hasta(A);
    expect(a.nuevos()).toEqual([[['REEL1', 'confirmed', 8]]]);
    expect(a.payloads.at(-1).waitlistOrigenId).toBe('w1');
    a.ctx.orders[B] = [{ ...CANA, qty: 1 }];
    a.abrir(B);
    await a.ctx.doConfirmPedido();
    expect(a.payloads.at(-1).waitlistOrigenId).toBeNull();
  });

  it('cancelar el que no está cargado también suelta solo el suyo', async () => {
    const a = dos();
    a.pasar('w1');
    a.pasar('w2');
    a.abrir(A);
    a.ctx.cancelPedido();
    await a.hasta(B);
    expect(a.payloads.at(-1)).toMatchObject({ waitlistOrigenId: 'w2', orderNumber: 710 });
    expect(a.etapa('w1')).toBe('abierta');
  });

  it('pasar por otro pedido mientras se reserva el número y volver: no mezcla órdenes', async () => {
    const a = dos({ espera: { w1: structuredClone(W1) } });
    let soltar;
    a.ctx.reserveNextOrderNumber = () => new Promise((r) => (soltar = r));
    a.ctx.orders[B] = [CANA];
    a.abrir(B);
    const primera = a.ctx.doConfirmPedido();
    a.pasar('w1');
    a.abrir(B);
    soltar('801');
    await primera;
    expect(a.payloads[0]).toMatchObject({ waitlistOrigenId: null, orderNumber: '801' });
    await a.hasta(A);
    expect(a.payloads.at(-1)).toMatchObject({ waitlistOrigenId: 'w1', orderNumber: 700 });
  });

  /** Confirma A desde la ORDEN 700 y, antes de llegar al servidor, hace `mientras`. */
  const enviando = async (a, mientras) => {
    a.pasar('w1');
    const real = a.ctx._tryCommitPedidoCF;
    a.ctx._tryCommitPedidoCF = async (d) => {
      a.ctx._tryCommitPedidoCF = real;
      await mientras();
      return real(d);
    };
    await a.revisar(A);
  };
  const OCUPADO = [T.FIJOS.otraEnCurso, 5000];

  it('volver a pasar la orden mientras se envía: avisa y no arma otro borrador', async () => {
    const a = dos();
    await enviando(a, () => {
      const antes = a.ctx.orders[A];
      expect(a.pasar('w1')).toBe(false);
      expect(a.ctx.orders[A]).toBe(antes);
      expect(a.ctx.showSyncTag).toHaveBeenLastCalledWith(...OCUPADO);
      // Otra orden sí se puede pasar.
      a.pasar('w2');
      expect(a.ctx.orders[B]).toHaveLength(1);
    });
    expect(a.nuevos()).toEqual([[['REEL1', 'confirmed', 8]]]);
    expect(a.ctx.orders[A]).toBeUndefined();
    await a.hasta(B);
    expect(a.payloads.at(-1)).toMatchObject({ waitlistOrigenId: 'w2', orderNumber: 710 });
  });

  /** Como si el primer control no estuviera. */
  const pasarIgual = (a) => {
    a.ctx._confirmacionBackorder.avisarSiSeEnvia = () => false;
    a.pasar('w1');
  };

  it('llega guardada y quedó otro borrador igual de la misma orden: se limpia', async () => {
    const a = dos();
    await enviando(a, () => pasarIgual(a));
    expect(a.ctx.orders[A]).toBeUndefined();
    expect(a.ctx._pendingPedidoWaitlistId).toBeNull();
    expect(a.ctx.closePedidoModal).toHaveBeenCalled();
    expect(a.errores).not.toHaveBeenCalled();
    expect(a.nuevos()).toHaveLength(1);
  });

  it('lo mismo, con otro pedido abierto: limpia el borrador y no toca el abierto', async () => {
    const a = dos();
    await enviando(a, () => {
      pasarIgual(a);
      a.pasar('w2');
    });
    expect(Object.keys(a.ctx.orders)).toEqual([B]);
    expect(a.ctx.closePedidoModal).not.toHaveBeenCalled();
    await a.hasta(B);
    expect(a.payloads.at(-1)).toMatchObject({ waitlistOrigenId: 'w2', orderNumber: 710 });
  });

  it.each([
    ['otro borrador de la misma orden', true],
    ['el mismo borrador', false],
  ])('llega guardada y %s ya es distinto: queda sin la orden y lo dice', async (_q, otro) => {
    const a = dos();
    await enviando(a, () => {
      if (otro) pasarIgual(a);
      a.ctx.orders[A] = [...a.ctx.orders[A], { ...CANA, qty: 1 }];
    });
    expect(a.errores.mock.calls).toEqual([[T.confirmadoConCambios(700)]]);
    expect(a.ctx.orders[A]).toHaveLength(2);
    expect(a.ctx._pendingPedidoWaitlistId).toBeNull();
    expect(a.nuevos()).toHaveLength(1);
  });

  it('la orden ya se procesó en otro lado: avisa, conserva, y pregunta antes de cargarla', async () => {
    const a = dos();
    a.pasar('w1');
    a.estado.revision_waitlist.w1.stage = 'consumed';
    await a.revisar(A);
    expect(a.nuevos()).toEqual([]);
    expect(a.errores.mock.calls).toEqual([[MENSAJES_VENDEDOR.WAITLIST_YA_CERRADA.texto]]);
    expect(a.ctx.orders[A]).toHaveLength(1);
    expect(a.ctx._pendingPedidoWaitlistId).toBeNull();
    const pregunta = T.ordenYaProcesada(700);
    a.ctx.confirm.mockClear().mockImplementation((t) => t !== pregunta);
    await a.revisar(A);
    expect(a.ctx.confirm).toHaveBeenLastCalledWith(pregunta);
    expect(a.payloads).toHaveLength(1);
    a.ctx.confirm.mockImplementation(() => true);
    await a.revisar(A);
    expect(a.payloads.at(-1).waitlistOrigenId).toBeNull();
    expect(a.nuevos()).toHaveLength(1);
    // Ya resuelto: no vuelve a preguntar.
    a.ctx.confirm.mockClear();
    a.ctx.orders[A] = [{ ...REEL, qty: 1, precio: 100 }];
    await a.revisar(A);
    expect(a.ctx.confirm).not.toHaveBeenCalledWith(pregunta);
  });

  describe.each(['reviewDejarEnEspera', 'enviarBorradorAListaEspera'])(
    '%s con la orden ya procesada',
    (nombre) => {
      const pregunta = T.ordenYaProcesadaEspera(700);
      async function rechazada(activa = true) {
        const a = dos({ activa });
        a.pasar('w1');
        if (activa) a.estado.revision_waitlist.w1.stage = 'consumed';
        if (activa) await a.revisar(A);
        a.abrir(A);
        a.ctx.confirm.mockReset().mockImplementation((t) => t !== pregunta);
        return a;
      }

      it('pregunta antes; si no acepta, el borrador queda como estaba', async () => {
        const a = await rechazada();
        await a.ctx[nombre]();
        expect(a.ctx.confirm.mock.calls).toEqual([[pregunta]]);
        expect(a.ctx._guardarCargaEspera).not.toHaveBeenCalled();
        expect(a.ctx.reserveNextOrderNumber).not.toHaveBeenCalled();
        expect(a.ctx.orders[A]).toHaveLength(1);
      });

      it('si acepta, lo mueve y no vuelve a preguntar por otro del mismo cliente', async () => {
        const a = await rechazada();
        a.ctx.confirm.mockImplementation(() => true);
        await a.ctx[nombre]();
        expect(a.ctx.confirm).toHaveBeenCalledWith(pregunta);
        expect(a.ctx._guardarCargaEspera).toHaveBeenCalledTimes(1);
        expect(a.ctx.orders[A]).toBeUndefined();
        a.ctx.confirm.mockClear();
        a.ctx.orders[A] = [{ ...REEL, precio: 100 }];
        a.abrir(A);
        await a.ctx[nombre]();
        expect(a.ctx.confirm).not.toHaveBeenCalledWith(pregunta);
        expect(a.ctx._guardarCargaEspera).toHaveBeenCalledTimes(2);
      });

      it('sin ningún producto de esa orden no pregunta', async () => {
        const a = await rechazada();
        a.ctx.orders[A] = [CANA];
        await a.ctx[nombre]();
        expect(a.ctx.confirm).not.toHaveBeenCalledWith(pregunta);
        expect(a.ctx._guardarCargaEspera).toHaveBeenCalledTimes(1);
      });

      it('apagado no pregunta', async () => {
        const a = await rechazada(false);
        a.ctx._confirmacionBackorder.recordarProcesada(A, { orderNumber: 700 });
        await a.ctx[nombre]();
        expect(a.ctx.confirm).not.toHaveBeenCalledWith(pregunta);
        expect(a.ctx._guardarCargaEspera).toHaveBeenCalledTimes(1);
      });
    }
  );

  it.each(['reviewDejarEnEspera', 'enviarBorradorAListaEspera'])(
    '%s mientras se confirma: avisa y no lo mueve',
    async (nombre) => {
      const a = dos();
      await enviando(a, async () => {
        a.ctx.confirm.mockClear();
        await a.ctx[nombre]();
        expect(a.ctx.showSyncTag).toHaveBeenLastCalledWith(...OCUPADO);
        expect(a.ctx.confirm).not.toHaveBeenCalled();
      });
      expect(a.ctx._guardarCargaEspera).not.toHaveBeenCalled();
      expect(a.nuevos()).toHaveLength(1);
    }
  );

  it('después de guardar, la orden se borra y sale enseguida de la lista', async () => {
    const a = dos();
    a.pasar('w1');
    a.ctx._updateWaitlistBadge.mockImplementation(() =>
      expect(a.ctx.revisionWaitlist.map((w) => w._id)).toEqual(['w2'])
    );
    await a.hasta(A);
    expect(a.borrados).toEqual(['revision_waitlist/w1']);
    expect(a.etapa('w1')).toBe(PROCESADA);
    expect(a.ctx.revisionWaitlist.map((w) => w._id)).toEqual(['w2']);
    expect(a.ctx._updateWaitlistBadge).toHaveBeenCalledTimes(1);
    expect(a.ctx._renderWaitlistSidebar).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['error', { red: { cortar: 1 } }],
    ['respuesta perdida', { red: { perder: 1 } }],
    ['volver de la pantalla', { decide: null, repetido: true }],
  ])('%s: no borra la orden y sigue en la lista', async (_q, { red, decide, repetido }) => {
    const a = dos({ decide });
    if (repetido) a.estado.pedidos.sep.lines.push(bo(3, 'REEL1'));
    a.pasar('w1');
    Object.assign(a.red, red);
    await a.revisar(A);
    expect(a.pantalla).toHaveBeenCalledTimes(repetido ? 1 : 0);
    expect(a.borrados).toEqual([]);
    expect(a.ctx.revisionWaitlist.map((w) => w._id)).toEqual(['w1', 'w2']);
  });

  it('sin pedido, la orden también se borra', async () => {
    const a = dos({ decide: { e: 0, q: 2 } });
    a.estado.pedidos.sep.lines.push(bo(3, 'REEL1'));
    a.pasar('w1');
    await a.hasta(A);
    expect(a.nuevos()).toEqual([]);
    expect(a.borrados).toEqual(['revision_waitlist/w1']);
    expect(a.ctx.revisionWaitlist.map((w) => w._id)).toEqual(['w2']);
  });

  it.each([
    ['vuelve sin guardar', null, []],
    ['guarda', { e: 0, q: 11 }, ['revision_waitlist/w1']],
    ['queda sin pedido', { e: 0, q: 2 }, ['revision_waitlist/w1']],
  ])('Generar Backorder desde la orden: %s', async (_q, decide, borrados) => {
    const a = dos({ decide });
    a.estado.pedidos.sep.lines.push(bo(3, 'REEL1'));
    vm.runInNewContext(extraer('window.waitlistGenerarBackorder = async function'), a.ctx);
    let confirmando;
    const real = a.ctx.doConfirmPedido;
    a.ctx.doConfirmPedido = () => (confirmando = real());
    a.ctx._wcardCurrent = { _id: 'w1', ...a.estado.revision_waitlist.w1 };
    await a.ctx.waitlistGenerarBackorder();
    await confirmando;
    expect(a.pantalla).toHaveBeenCalledTimes(1);
    expect(a.borrados).toEqual(borrados);
  });

  it('otro equipo con un borrador de la misma orden: no la carga de nuevo', async () => {
    const a = dos();
    const b = dos({ equipo: 'otro-' });
    a.pasar('w1');
    b.pasar('w1');
    // Los dos equipos comparten la base, marcas incluidas.
    a.estado.pedido_draft_locks = {};
    Object.assign(b.estado, a.estado);
    await a.hasta(A);
    expect(a.etapa('w1')).toBe(PROCESADA);
    await b.revisar(A);
    expect(b.payloads[0].draftId).not.toBe(a.payloads[0].draftId);
    expect(b.errores.mock.calls).toEqual([[MENSAJES_VENDEDOR.WAITLIST_YA_CERRADA.texto]]);
    expect(a.nuevos()).toHaveLength(1);
  });

  it('apagado, la orden se borra como hoy', async () => {
    const a = dos({ activa: false });
    a.pasar('w1');
    await a.revisar(A);
    expect(a.nuevos()).toHaveLength(1);
    expect(new Set(a.borrados)).toEqual(new Set(['revision_waitlist/w1']));
    expect(a.estado.revision_waitlist.w1).toBeUndefined();
  });

  it('cancelar mientras se envía: lo nuevo del mismo cliente no se borra ni pierde su orden', async () => {
    const a = dos({ espera: { w1: structuredClone(W1) } });
    a.ctx.orders[A] = [{ ...CANA, qty: 2 }];
    a.estado.revision_waitlist.w1.stage = 'consumed';
    a.abrir(A);
    const enviar = a.ctx._tryCommitPedidoCF;
    a.ctx._tryCommitPedidoCF = async () => {
      a.ctx.cancelPedido();
      a.pasar('w1');
      return GUARDADO;
    };
    await a.ctx.doConfirmPedido();
    a.ctx._tryCommitPedidoCF = enviar;
    expect(a.ctx.orders[A].map((l) => l.code)).toEqual(['REEL1']);
    expect(a.ctx._pendingPedidoWaitlistId).toBe('w1');
    expect(a.ctx.closePedidoModal).toHaveBeenCalledTimes(1);
  });
});

describe('soltar un borrador mientras se envía', () => {
  const lento = () => {
    let responde;
    deps.enviar.mockImplementationOnce((doc) => {
      envios.push(structuredClone(doc));
      return new Promise((r) => (responde = r));
    });
    const fin = flujo.confirmar(pedido());
    return async (r) => {
      flujo.soltar(CLAVE);
      responde(r);
      return fin;
    };
  };

  it('si se pierde la respuesta, cargar lo mismo es el mismo envío', async () => {
    responder(HIT);
    const enviar = deps.enviar.getMockImplementation();
    const terminar = lento();
    expect(await terminar(null)).toMatchObject({ estado: 'no' });
    deps.enviar.mockImplementation(enviar);
    await flujo.confirmar(pedido({ orderNumber: '802' }));
    expect(distintos()).toBe(1);
    expect(deps.avisar).toHaveBeenLastCalledWith(T.yaGuardada('801'), 5000);
  });

  it.each([
    ['guardado', GUARDADO],
    ['rechazo', rechazo('CLIENT_HAS_OPEN_WAITLIST')],
  ])('con una respuesta definitiva (%s) se olvida', async (_q, r) => {
    responder(GUARDADO);
    const terminar = lento();
    expect(await terminar(r)).toMatchObject({ suelto: true });
    await flujo.confirmar(pedido());
    expect(distintos()).toBe(2);
  });

  it.each([
    ['sin respuesta', null],
    ['error', rechazo('ALGO_RARO')],
    ['rechazo', rechazo('SNAPSHOT_TOO_OLD')],
  ])('%s: no dice que la carga sigue acá', async (_q, r) => {
    const terminar = lento();
    await terminar(r);
    expect(deps.mostrarError.mock.calls).toEqual([[T.FIJOS.envioDejado]]);
    expect(T.FIJOS.envioDejado).not.toMatch(/sigue acá/);
  });

  it('si el servidor pregunta, no abre la pantalla de un pedido que ya no está', async () => {
    const terminar = lento();
    expect(await terminar(rechazo('BO_DECISION_REQUIRED', DATOS))).toMatchObject({ estado: 'no' });
    expect(deps.abrirPantalla).not.toHaveBeenCalled();
    expect(deps.enviar).toHaveBeenCalledTimes(1);
  });
});

it('un envío sin pedido que llegó tarde: avisa y conserva lo cambiado', async () => {
  responder(null, rechazo('BO_DECISION_REQUIRED', DATOS), { ...SIN_PEDIDO, idempotentHit: true });
  await flujo.confirmar(pedido());
  deps.mostrarError.mockClear();
  const otro = pedido({ lines: [{ code: 'CANA1', qty: 12, precio: 100 }] });
  expect((await flujo.confirmar(otro)).estado).toBe('cambios');
  expect(deps.mostrarError.mock.calls).toEqual([[T.FIJOS.ajusteConCambios]]);
});

it.each([
  ['sin datos', undefined],
  ['vacío', {}],
])(
  'un rechazo sin filas (%s) no abre la pantalla: avisa y deja volver a cargar',
  async (_q, data) => {
    responder(rechazo('BO_DECISION_STALE', data), GUARDADO);
    expect((await flujo.confirmar(pedido())).estado).toBe('no');
    expect(deps.abrirPantalla).not.toHaveBeenCalled();
    expect(deps.mostrarError).toHaveBeenCalledTimes(1);
    expect((await flujo.confirmar(pedido())).estado).toBe('guardado');
    expect(envios[1]._boCarga).toEqual(VACIA);
  }
);

describe('camino anterior (validación apagada en la app)', () => {
  const W = {
    clientCardCode: 'C100',
    clientName: 'CLIENTE DE EJEMPLO',
    orderNumber: 700,
    ownerUid: 'vde-1',
    assignedVendorUid: 'vde-1',
    closedAt: null,
    items: [{ code: 'CANA1', qty: 10 }],
  };
  const AVISO = 'No quedó nada nuevo para cargar. El backorder se actualizó';
  const apagada = () => {
    const a = app({ activa: false, espera: { w1: structuredClone(W) } });
    a.ctx.__phase0.pure.mensajesVendedor = {
      MENSAJES_VENDEDOR,
      getMensajeParaErrorCode,
      formatMensajeConCodigo,
    };
    a.ctx._pendingPedidoWaitlistId = 'w1';
    a.ctx._pendingPedidoOrderNumber = 700;
    return a;
  };

  it.each([
    ['a la primera', [SIN_PEDIDO]],
    ['después de aceptar el stock', [rechazo('STOCK_CHANGED', {}), SIN_PEDIDO]],
  ])('sin pedido %s: no agrega uno vacío y cierra todo como al guardar', async (_q, rs) => {
    const a = apagada();
    const cola = [...rs];
    a.ctx._tryCommitPedidoCF = async () => cola.shift();
    await a.ctx.doConfirmPedido();
    expect(cola).toEqual([]);
    expect(a.ctx.pending).toEqual({});
    expect(a.ctx.savePending).not.toHaveBeenCalled();
    expect(a.ctx.orders).toEqual({});
    expect(a.ctx.saveOrders).toHaveBeenCalled();
    expect(a.borrados).toEqual(['revision_waitlist/w1']);
    expect(a.ctx._pendingPedidoWaitlistId).toBeNull();
    expect(a.ctx._pendingPedidoOrderNumber).toBeNull();
    expect(a.ctx.closeConfirmDialog).toHaveBeenCalled();
    expect(a.ctx.closePedidoModal).toHaveBeenCalled();
    expect(a.ctx.setPedidoView).not.toHaveBeenCalled();
    expect(a.ctx.showSyncTag).toHaveBeenLastCalledWith(AVISO, 5000);
    expect(a.ctx.alert).not.toHaveBeenCalled();
  });

  it('con pedido, lo agrega a Pendientes como siempre', async () => {
    const a = apagada();
    a.ctx._tryCommitPedidoCF = async () => GUARDADO;
    await a.ctx.doConfirmPedido();
    expect(a.ctx.pending[CLAVE]).toMatchObject([{ _fsId: 'p1' }]);
    expect(a.ctx.showSyncTag).not.toHaveBeenCalledWith(AVISO, 5000);
  });

  it.each(['BO_DECISION_REQUIRED', 'BO_DECISION_STALE'])(
    '%s: pide actualizar la app y volver a cargar',
    async (codigo) => {
      const a = apagada();
      a.ctx._tryCommitPedidoCF = async () => rechazo(codigo, DATOS);
      await a.ctx.doConfirmPedido();
      const [[texto]] = a.ctx.alert.mock.calls;
      expect(texto).toMatch(/Actualizá la app y volvé a cargar/);
      expect(texto).toContain(`Código técnico: ${codigo}`);
      expect(a.ctx.orders[CLAVE]).toHaveLength(1);
    }
  );
});
