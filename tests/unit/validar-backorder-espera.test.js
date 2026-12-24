// Conexión de las cargas en lista de espera con la función nueva y la pantalla.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { guardarCargaEsperaCore } from '../../functions/core/guardar-carga-espera-core.js';
import { crearCargaEspera } from '../../src/domains/validar-backorder-cargas.js';
import * as T from '../../src/pure/backorder-carga-texts.js';
import { makeDb } from '../fixtures/firestore-falso.js';

const SIN_ORDEN = 'No quedó nada nuevo para cargar. El backorder se actualizó';
const CENTINELA = { _methodName: 'serverTimestamp' };
const DATOS = { clientName: 'CLIENTE DE EJEMPLO', repetidos: [], otros: [], puedeBajar: {} };
const DECIDIDO = {
  decisiones: [{ sku: 'CANA1', e: 0, q: 20, xVisto: 45 }],
  otros: [{ sku: 'REEL9', q: 1, xVisto: 2 }],
};
const GUARDADA = {
  ok: true,
  waitlistId: 'w-nueva',
  unified: false,
  absorbedOrderNumbers: [],
  sinOrden: false,
};
const rechazo = (errorCode, data) => ({ ok: false, errorCode, ...(data && { data }) });
const UNIFICAR = (id = 'w1', n = 700, otras = 0) =>
  rechazo('UNIFICAR_REQUERIDO', { waitlistId: id, orderNumber: n, otras });
const caida = () => Object.assign(new Error('internal xyz'), { code: 'functions/unavailable' });

const carga = (extra = {}) => ({
  clientName: 'CLIENTE DE EJEMPLO',
  clientCardCode: 'C100',
  orderNumber: '801',
  ownerUid: 'vde-1',
  ownerEmail: 'vde@example.com',
  items: [{ code: 'CANA1', desc: 'Producto', qty: 10, firstStockTotal: null }],
  createdAt: CENTINELA,
  updatedAt: CENTINELA,
  ...extra,
});

let deps;
let ids;
let reloj;
/** Respuestas de la función, en orden. Un Error es una caída. */
const responder = (...respuestas) => {
  for (const r of respuestas) {
    if (r instanceof Error) deps.llamar.mockRejectedValueOnce(r);
    else deps.llamar.mockResolvedValueOnce(r);
  }
};
const enviado = (n = 0) => deps.llamar.mock.calls[n][0];
async function conModo(modo) {
  deps.leerModo.mockImplementation(async () => modo);
  const flujo = crearCargaEspera(deps);
  await flujo.iniciarSesion(true);
  return flujo;
}

beforeEach(() => {
  ids = 0;
  reloj = 0;
  deps = {
    leerModo: vi.fn(),
    actual: vi.fn(async () => ({ docRef: { id: 'viejo' }, unified: false, cancelled: false })),
    llamar: vi.fn(),
    abrirPantalla: vi.fn(async () => DECIDIDO),
    enriquecer: vi.fn(),
    leerOrden: vi.fn(async () => ({
      orderNumber: 700,
      items: [{ code: 'REEL1', qty: 3 }],
      ownerDisplayName: 'Vendedor Uno',
    })),
    preguntaUnificar: vi.fn((desc, otras) => `¿Unificar ${desc} +${otras}?`),
    confirmar: vi.fn(() => true),
    avisar: vi.fn(),
    mostrarError: vi.fn(),
    registrarFallo: vi.fn(),
    refDe: (id) => ({ id, path: `revision_waitlist/${id}` }),
    ahora: () => reloj,
    nuevoId: () => `envio-${String(++ids).padStart(6, '0')}`,
  };
});

describe('camino actual', () => {
  it.each(['apagado', undefined, 'otra-cosa'])(
    'modo %s: misma llamada y mismo resultado',
    async (modo) => {
      const flujo = await conModo(modo);
      const p = carga();
      const copia = structuredClone(p);
      const opts = { excluirPedidoId: 'ped-1' };
      const r = await flujo.guardar(p, 'creacion_excel', opts);
      expect(deps.actual.mock.calls).toEqual([[p, 'creacion_excel', opts]]);
      expect(deps.actual.mock.calls[0][0]).toBe(p);
      expect(p).toEqual(copia);
      expect(r).toBe(await deps.actual.mock.results[0].value);
      expect(deps.llamar).not.toHaveBeenCalled();
      expect(flujo.activa()).toBe(false);
    }
  );

  it('si el modo no se puede leer, o todavía no llegó, vale apagado', async () => {
    deps.leerModo.mockRejectedValue(new Error('permission-denied'));
    const flujo = crearCargaEspera(deps);
    await flujo.guardar(carga(), 'x');
    await flujo.iniciarSesion(true);
    await flujo.guardar(carga(), 'x');
    expect(deps.actual).toHaveBeenCalledTimes(2);
  });

  it('un error del camino actual sigue llegando a quien llamó', async () => {
    const flujo = await conModo('apagado');
    const e = new Error('x');
    deps.actual.mockRejectedValue(e);
    await expect(flujo.guardar(carga(), 'x')).rejects.toBe(e);
    expect(deps.mostrarError).not.toHaveBeenCalled();
  });

  it('Stock Asignado (opts.batch) no cambia aunque esté prendido', async () => {
    const flujo = await conModo('exigir');
    const batch = {};
    await flujo.guardar(carga(), 'creacion_cpst', { batch });
    expect(deps.actual).toHaveBeenCalledWith(expect.anything(), 'creacion_cpst', { batch });
    expect(deps.llamar).not.toHaveBeenCalled();
  });

  it('el modo se lee una vez por sesión y salir lo apaga', async () => {
    const flujo = await conModo('pantalla');
    responder(GUARDADA, GUARDADA);
    await flujo.guardar(carga(), 'x');
    await flujo.guardar(carga(), 'x');
    expect(deps.leerModo).toHaveBeenCalledTimes(1);
    await flujo.iniciarSesion(false);
    expect(deps.leerModo).toHaveBeenCalledTimes(1);
    expect(flujo.activa()).toBe(false);
  });

  it('una lectura lenta de la sesión anterior no pisa a la nueva', async () => {
    let soltar;
    deps.leerModo.mockReturnValueOnce(new Promise((r) => (soltar = r)));
    deps.leerModo.mockResolvedValueOnce('apagado');
    const flujo = crearCargaEspera(deps);
    const vieja = flujo.iniciarSesion(true);
    await flujo.iniciarSesion(true);
    soltar('exigir');
    await vieja;
    expect(flujo.activa()).toBe(false);
  });
});

describe('envío', () => {
  it.each(['pantalla', 'exigir'])('modo %s: guarda por la función', async (modo) => {
    const flujo = await conModo(modo);
    responder(GUARDADA);
    const r = await flujo.guardar(carga(), 'creacion_manual');
    expect(deps.actual).not.toHaveBeenCalled();
    expect(r).toMatchObject({
      docRef: { id: 'w-nueva' },
      unified: false,
      cancelled: false,
      absorbedOrderNumbers: [],
      sinOrden: false,
      viaServidor: true,
      aviso: 'Pedido guardado en lista de espera (ORDEN 801)',
    });
  });

  it('manda solo datos simples aceptados, con vendedor del cliente y sin SKU repetidos', async () => {
    const flujo = await conModo('pantalla');
    deps.enriquecer.mockImplementation((p) => {
      p.vendorAssigned = 'VENDEDOR UNO';
      p.assignedVendorUid = 'vde-1';
    });
    responder(GUARDADA);
    const p = carga({
      fromBorrador: true,
      deliveryDetails: { sucursalDireccion: 'Calle 1' },
      items: [
        { code: 'CANA1', desc: 'Producto', qty: 4, firstDisponible: undefined },
        { code: 'cana1 ', desc: 'Producto', qty: 6 },
      ],
    });
    await flujo.guardar(p, 'creacion_excel', { excluirPedidoId: 'ped-1' });
    expect(enviado()).toEqual({
      requestId: 'envio-000001',
      sourceLabel: 'creacion_excel',
      excluirPedidoId: 'ped-1',
      orden: {
        clientName: 'CLIENTE DE EJEMPLO',
        clientCardCode: 'C100',
        orderNumber: '801',
        vendorAssigned: 'VENDEDOR UNO',
        assignedVendorUid: 'vde-1',
        fromBorrador: true,
        deliveryDetails: { sucursalDireccion: 'Calle 1' },
        items: [{ code: 'CANA1', desc: 'Producto', qty: 10 }],
      },
    });
    expect(deps.avisar).toHaveBeenCalledWith('Se fusionaron 1 línea(s) con el mismo SKU');
  });

  it('doble toque: la segunda se descarta sin molestar a la primera', async () => {
    const flujo = await conModo('pantalla');
    let soltar;
    deps.llamar.mockReturnValueOnce(new Promise((r) => (soltar = r)));
    const primera = flujo.guardar(carga(), 'x');
    expect(await flujo.guardar(carga(), 'x')).toMatchObject({ cancelled: true, docRef: null });
    soltar(GUARDADA);
    expect((await primera).cancelled).toBe(false);
    expect(deps.llamar).toHaveBeenCalledTimes(1);
    responder(GUARDADA);
    expect((await flujo.guardar(carga(), 'x')).cancelled).toBe(false);
  });
});

describe('unificar', () => {
  it('pregunta como hoy y acepta con el id recibido', async () => {
    const flujo = await conModo('pantalla');
    responder(UNIFICAR('w1', 700, 2), {
      ...GUARDADA,
      waitlistId: 'w1',
      unified: true,
      targetOrderNumber: 700,
      absorbedOrderNumbers: [650, 651],
    });
    const r = await flujo.guardar(carga(), 'x');
    expect(deps.leerOrden).toHaveBeenCalledWith('w1');
    expect(deps.confirmar).toHaveBeenCalledWith(
      '¿Unificar ORDEN 700 (1 SKU, 3 unidades por Vendedor Uno) +2?'
    );
    expect(enviado(1)).toEqual({ ...enviado(0), unificarCon: 'w1' });
    expect(r).toMatchObject({
      docRef: { id: 'w1' },
      unified: true,
      targetOrderNumber: 700,
      absorbedOrderNumbers: [650, 651],
      aviso: 'Se actualizó la ORDEN 700 en lista de espera',
    });
  });

  it('cancelar no guarda nada', async () => {
    const flujo = await conModo('pantalla');
    deps.confirmar.mockReturnValue(false);
    responder(UNIFICAR());
    const r = await flujo.guardar(carga(), 'x');
    expect(r).toEqual({
      docRef: null,
      unified: false,
      cancelled: true,
      absorbedOrderNumbers: [],
      sinOrden: false,
    });
    expect(deps.llamar).toHaveBeenCalledTimes(1);
    expect(deps.mostrarError).not.toHaveBeenCalled();
  });

  it('si ahora es otra orden vuelve a preguntar, sin perder lo decidido', async () => {
    const flujo = await conModo('pantalla');
    responder(
      UNIFICAR('w1'),
      rechazo('BO_DECISION_REQUIRED', DATOS),
      UNIFICAR('w2', 701),
      GUARDADA
    );
    await flujo.guardar(carga(), 'x');
    expect(deps.confirmar).toHaveBeenCalledTimes(2);
    expect(enviado(3)).toMatchObject({ unificarCon: 'w2', ...DECIDIDO });
  });

  it('si no puede leer la orden, la nombra por su número', async () => {
    const flujo = await conModo('pantalla');
    deps.leerOrden.mockRejectedValue(new Error('x'));
    responder(UNIFICAR(), GUARDADA);
    await flujo.guardar(carga(), 'x');
    expect(deps.confirmar).toHaveBeenCalledWith('¿Unificar ORDEN 700 +0?');
  });
});

describe('decidir', () => {
  it('REQUIRED abre la pantalla y reenvía con el mismo envío', async () => {
    const flujo = await conModo('pantalla');
    responder(rechazo('BO_DECISION_REQUIRED', DATOS), GUARDADA);
    await flujo.guardar(carga(), 'x');
    expect(deps.abrirPantalla.mock.calls).toEqual([[DATOS, undefined]]);
    expect(enviado(1)).toEqual({ ...enviado(0), ...DECIDIDO });
    expect(deps.avisar).not.toHaveBeenCalled();
  });

  it('volver de la pantalla no guarda', async () => {
    const flujo = await conModo('pantalla');
    deps.abrirPantalla.mockResolvedValue(null);
    responder(rechazo('BO_DECISION_REQUIRED', DATOS));
    expect(await flujo.guardar(carga(), 'x')).toMatchObject({ cancelled: true, docRef: null });
    expect(deps.llamar).toHaveBeenCalledTimes(1);
  });

  it('STALE la reabre con los datos nuevos, las previas completas y un aviso', async () => {
    const flujo = await conModo('pantalla');
    const nuevos = { ...DATOS, skus: ['CANA1'] };
    responder(
      rechazo('BO_DECISION_REQUIRED', DATOS),
      rechazo('BO_DECISION_STALE', nuevos),
      GUARDADA
    );
    await flujo.guardar(carga(), 'x');
    expect(deps.abrirPantalla.mock.calls[1]).toEqual([nuevos, DECIDIDO]);
    expect(deps.avisar).toHaveBeenCalledWith(T.FIJOS.revisarNumeros, 5000);
    expect(new Set(deps.llamar.mock.calls.map(([p]) => p.requestId)).size).toBe(1);
  });

  it('volver a espera trae el aviso por si después no se puede borrar el pedido', async () => {
    const flujo = await conModo('pantalla');
    responder(GUARDADA, GUARDADA);
    const opts = { excluirPedidoId: 'ped-1' };
    expect((await flujo.guardar(carga(), 'x', opts)).avisoSinBorrar).toBe(T.FIJOS.pedidoSinBorrar);
    expect(await flujo.guardar(carga(), 'x')).not.toHaveProperty('avisoSinBorrar');
  });

  it('dos INVALID seguidos: avisa y para', async () => {
    const flujo = await conModo('pantalla');
    const invalida = rechazo('BO_DECISION_INVALID', DATOS);
    responder(rechazo('BO_DECISION_REQUIRED', DATOS), invalida, invalida);
    const r = await flujo.guardar(carga(), 'x');
    expect(r.cancelled).toBe(true);
    expect(deps.abrirPantalla).toHaveBeenCalledTimes(2);
    expect(deps.mostrarError.mock.calls).toEqual([[T.FIJOS.noSeGuardo]]);
  });

  it('INVALID salteado no corta', async () => {
    const flujo = await conModo('pantalla');
    const invalida = rechazo('BO_DECISION_INVALID', DATOS);
    responder(invalida, rechazo('BO_DECISION_STALE', DATOS), invalida, GUARDADA);
    expect((await flujo.guardar(carga(), 'x')).cancelled).toBe(false);
  });

  it('sin orden: no hay documento y el aviso dura lo suficiente', async () => {
    const flujo = await conModo('pantalla');
    responder({ ...GUARDADA, waitlistId: null, sinOrden: true });
    expect(await flujo.guardar(carga(), 'x')).toMatchObject({
      docRef: null,
      sinOrden: true,
      cancelled: false,
      aviso: SIN_ORDEN,
      avisoMs: 5000,
    });
  });
});

describe('errores y reintentos', () => {
  it('sin respuesta: avisa, conserva la carga y no escribe por otro lado', async () => {
    const flujo = await conModo('pantalla');
    const e = caida();
    responder(e);
    const r = await flujo.guardar(carga(), 'creacion_excel');
    expect(r).toMatchObject({ cancelled: true, docRef: null });
    expect(deps.actual).not.toHaveBeenCalled();
    expect(deps.mostrarError.mock.calls).toEqual([[T.FIJOS.sinRespuesta]]);
    expect(deps.registrarFallo).toHaveBeenCalledWith(e, 'creacion_excel');
  });

  it('una respuesta vacía cuenta como sin respuesta', async () => {
    const flujo = await conModo('pantalla');
    responder(null);
    await flujo.guardar(carga(), 'x');
    expect(deps.mostrarError).toHaveBeenCalledWith(T.FIJOS.sinRespuesta);
  });

  it('repetir la misma carga usa el mismo envío y el número del primero', async () => {
    const flujo = await conModo('pantalla');
    responder(caida(), GUARDADA, GUARDADA);
    await flujo.guardar(carga(), 'x');
    const r = await flujo.guardar(carga({ orderNumber: '802' }), 'x');
    expect(enviado(1)).toEqual(enviado(0));
    expect(r.aviso).toContain('ORDEN 801');
    // Ya se guardó: cargar lo mismo a propósito es otra carga.
    await flujo.guardar(carga({ orderNumber: '803' }), 'x');
    expect(enviado(2).requestId).not.toBe(enviado(0).requestId);
    expect(enviado(2).orden.orderNumber).toBe('803');
  });

  it.each([
    ['cliente', carga({ clientCardCode: 'C200' }), 'x', {}],
    ['cantidad', carga({ items: [{ code: 'CANA1', qty: 11 }] }), 'x', {}],
    ['origen', carga(), 'y', {}],
    ['pedido devuelto', carga(), 'x', { excluirPedidoId: 'ped-2' }],
  ])('si cambia %s es otro envío', async (_que, otra, origen, opts) => {
    const flujo = await conModo('pantalla');
    responder(caida(), GUARDADA);
    await flujo.guardar(carga(), 'x');
    await flujo.guardar(otra, origen, opts);
    expect(enviado(1).requestId).not.toBe(enviado(0).requestId);
  });

  it('cancelar o cambiar de usuario olvida el envío', async () => {
    const flujo = await conModo('pantalla');
    deps.confirmar.mockReturnValue(false);
    responder(caida(), UNIFICAR(), caida(), GUARDADA);
    for (let i = 0; i < 3; i++) await flujo.guardar(carga(), 'x');
    expect(enviado(1).requestId).toBe(enviado(0).requestId);
    expect(enviado(2).requestId).not.toBe(enviado(0).requestId);
    await flujo.iniciarSesion(true);
    await flujo.guardar(carga(), 'x');
    expect(enviado(3).requestId).not.toBe(enviado(2).requestId);
  });

  it('un rechazo con explicación la muestra; uno desconocido no muestra códigos', async () => {
    const flujo = await conModo('pantalla');
    responder(
      { ...rechazo('VALIDATION_ERROR'), message: 'Revisá la cantidad de CANA1.' },
      { ...rechazo('ALGO_RARO'), message: 'TypeError at x' }
    );
    expect((await flujo.guardar(carga(), 'x')).cancelled).toBe(true);
    expect((await flujo.guardar(carga(), 'x')).cancelled).toBe(true);
    expect(deps.mostrarError.mock.calls).toEqual([
      ['Revisá la cantidad de CANA1.'],
      [T.FIJOS.noSeGuardo],
    ]);
  });
});

describe('carga repetida que ya se había guardado', () => {
  const REPETIDA = { ...GUARDADA, repetida: true };
  const con = (direccion, extra = {}) =>
    carga({
      deliveryMethod: 'SUCURSAL',
      deliveryDetails: { sucursalDireccion: direccion },
      observaciones: 'Llamar antes',
      ...extra,
    });

  it('lo dice y nombra la orden del primer envío', async () => {
    const flujo = await conModo('pantalla');
    responder(caida(), REPETIDA);
    await flujo.guardar(con('Calle 1'), 'x');
    deps.mostrarError.mockClear();
    expect(await flujo.guardar(con('Calle 1', { orderNumber: '802' }), 'x')).toMatchObject({
      repetida: true,
      entregaDistinta: false,
      aviso: 'Este pedido ya se había guardado la primera vez (ORDEN 801)',
    });
    expect(deps.mostrarError).not.toHaveBeenCalled();
  });

  it('si se había unificado nombra la orden que lo recibió', async () => {
    const flujo = await conModo('pantalla');
    responder(caida(), { ...REPETIDA, unified: true, targetOrderNumber: 700 });
    await flujo.guardar(carga(), 'x');
    expect((await flujo.guardar(carga(), 'x')).aviso).toBe(
      'Este pedido ya se había guardado la primera vez (ORDEN 700)'
    );
  });

  it.each([
    ['la entrega', con('Calle 2')],
    ['las observaciones', con('Calle 1', { observaciones: 'Otra cosa' })],
  ])('si cambió %s, avisa que quedó lo anterior', async (_que, otra) => {
    const flujo = await conModo('pantalla');
    responder(caida(), REPETIDA);
    await flujo.guardar(con('Calle 1'), 'x');
    deps.mostrarError.mockClear();
    expect((await flujo.guardar(otra, 'x')).entregaDistinta).toBe(true);
    expect(deps.mostrarError.mock.calls).toEqual([[T.FIJOS.entregaAnterior]]);
  });

  it('un envío del medio también cuenta', async () => {
    const flujo = await conModo('pantalla');
    responder(caida(), caida(), REPETIDA);
    await flujo.guardar(con('Calle 1'), 'x');
    await flujo.guardar(con('Calle 2'), 'x');
    expect((await flujo.guardar(con('Calle 1'), 'x')).entregaDistinta).toBe(true);
  });

  it('un guardado nuevo no habla de repetidos', async () => {
    const flujo = await conModo('pantalla');
    responder(caida(), GUARDADA);
    await flujo.guardar(con('Calle 1'), 'x');
    expect(await flujo.guardar(con('Calle 2'), 'x')).toMatchObject({
      repetida: false,
      entregaDistinta: false,
    });
  });

  it('el envío sin respuesta vence a los 15 minutos del último intento', async () => {
    const flujo = await conModo('pantalla');
    responder(caida(), caida(), GUARDADA);
    await flujo.guardar(carga(), 'x');
    reloj = 14 * 60_000;
    await flujo.guardar(carga(), 'x');
    expect(enviado(1).requestId).toBe(enviado(0).requestId);
    reloj += 15 * 60_000;
    await flujo.guardar(carga(), 'x');
    expect(enviado(2).requestId).not.toBe(enviado(0).requestId);
  });
});

describe('volver a espera', () => {
  const opts = { excluirPedidoId: 'ped-1' };
  const otros = { items: [{ code: 'CANA1', qty: 7 }] };
  const REPETIDA = { ...GUARDADA, repetida: true };

  it('repetir con los mismos productos es el mismo envío y completa el movimiento', async () => {
    const flujo = await conModo('pantalla');
    responder(GUARDADA, REPETIDA);
    await flujo.guardar(carga(), 'x', opts);
    reloj = 60 * 60_000;
    const r = await flujo.guardar(carga({ orderNumber: '802' }), 'x', opts);
    expect(enviado(1).requestId).toBe(enviado(0).requestId);
    expect(r).toMatchObject({ repetida: true, cancelled: false });
    expect(r.aviso).toBe('Pedido guardado en lista de espera (ORDEN 801)');
    expect(deps.mostrarError).not.toHaveBeenCalled();
  });

  it.each([
    ['creada', {}, 'a la ORDEN 801 con'],
    ['unificada', { unified: true, targetOrderNumber: 700 }, 'a la ORDEN 700 con'],
    ['sin orden', { waitlistId: null, sinOrden: true }, 'no quedó nada para cargar'],
  ])('con productos cambiados (%s) avisa y conserva el pedido', async (_que, extra, texto) => {
    const flujo = await conModo('pantalla');
    responder(...[GUARDADA, REPETIDA, REPETIDA].map((r) => ({ ...r, ...extra })));
    await flujo.guardar(carga(), 'x', opts);
    const r = await flujo.guardar(carga(otros), 'x', opts);
    expect(r).toMatchObject({ cancelled: true, docRef: null });
    expect(deps.mostrarError).toHaveBeenCalledTimes(1);
    expect(deps.mostrarError.mock.calls[0][0]).toContain(texto);
    expect(deps.mostrarError.mock.calls[0][0]).toContain('el pedido sigue en Pendientes');
    // Con los productos de antes ya no hay nada que perder: termina de moverse.
    expect((await flujo.guardar(carga(), 'x', opts)).cancelled).toBe(false);
    expect(enviado(2).requestId).toBe(enviado(0).requestId);
  });

  it('también si el primer intento quedó sin respuesta', async () => {
    const flujo = await conModo('pantalla');
    responder(caida(), REPETIDA);
    await flujo.guardar(carga(), 'x', opts);
    expect((await flujo.guardar(carga(otros), 'x', opts)).cancelled).toBe(true);
  });

  it('A sin respuesta, B guardada sin borrar el pedido, B otra vez: termina de moverse', async () => {
    const flujo = await conModo('pantalla');
    responder(caida(), GUARDADA, REPETIDA, REPETIDA);
    await flujo.guardar(carga(), 'x', opts);
    expect((await flujo.guardar(carga(otros), 'x', opts)).cancelled).toBe(false);
    deps.mostrarError.mockClear();
    expect((await flujo.guardar(carga(otros), 'x', opts)).cancelled).toBe(false);
    expect(deps.mostrarError).not.toHaveBeenCalled();
    // A ya no es lo guardado: borrarlo perdería cambios.
    expect((await flujo.guardar(carga(), 'x', opts)).cancelled).toBe(true);
  });

  it('A guardada sin borrar el pedido, cantidad inválida, A otra vez: termina de moverse', async () => {
    const flujo = await conModo('pantalla');
    responder(GUARDADA, rechazo('VALIDATION_ERROR'), REPETIDA);
    await flujo.guardar(carga(), 'x', opts);
    await flujo.guardar(carga(otros), 'x', opts);
    deps.mostrarError.mockClear();
    expect((await flujo.guardar(carga(), 'x', opts)).cancelled).toBe(false);
    expect(deps.mostrarError).not.toHaveBeenCalled();
  });

  it('trae el aviso por si el pedido cambia mientras se guarda', async () => {
    const flujo = await conModo('pantalla');
    responder(GUARDADA, { ...GUARDADA, waitlistId: null, sinOrden: true });
    expect((await flujo.guardar(carga(), 'x', opts)).avisoConCambios).toBe(
      T.movidaConCambios('801')
    );
    const r = await flujo.guardar(carga(), 'x', { excluirPedidoId: 'ped-2' });
    expect(r.avisoConCambios).toBe(T.FIJOS.movidaSinOrdenConCambios);
  });

  it('cancelar lo libera', async () => {
    const flujo = await conModo('pantalla');
    deps.confirmar.mockReturnValueOnce(false);
    responder(UNIFICAR(), GUARDADA);
    await flujo.guardar(carga(), 'x', opts);
    await flujo.guardar(carga(), 'x', opts);
    expect(enviado(1).requestId).not.toBe(enviado(0).requestId);
  });
});

describe('sin permiso o sin sesión', () => {
  it.each(['unauthenticated', 'functions/unauthenticated', 'functions/permission-denied'])(
    '%s: no se guardó y no se habla de la conexión',
    async (code) => {
      const flujo = await conModo('pantalla');
      responder(Object.assign(new Error('x'), { code }), GUARDADA);
      expect((await flujo.guardar(carga(), 'x')).cancelled).toBe(true);
      expect(deps.mostrarError.mock.calls).toEqual([[T.FIJOS.sinAcceso]]);
      await flujo.guardar(carga(), 'x');
      expect(enviado(1).requestId).not.toBe(enviado(0).requestId);
    }
  );

  it('no olvida un envío anterior que pudo haberse guardado', async () => {
    const flujo = await conModo('pantalla');
    const negado = Object.assign(new Error('x'), { code: 'functions/permission-denied' });
    responder(caida(), negado, GUARDADA);
    for (let i = 0; i < 3; i++) await flujo.guardar(carga(), 'x');
    expect(enviado(2).requestId).toBe(enviado(0).requestId);
  });
});

describe('cantidad inválida al repetir', () => {
  const invalida = { ...rechazo('VALIDATION_ERROR'), message: 'Revisá la cantidad de CANA1.' };
  /** Ids usados al mandar lo mismo una vez por respuesta. */
  async function idsDe(...respuestas) {
    const flujo = await conModo('pantalla');
    responder(...respuestas);
    for (const _ of respuestas) {
      await flujo.guardar(carga(), 'x', { excluirPedidoId: 'ped-1' });
    }
    return new Set(deps.llamar.mock.calls.map(([e]) => e.requestId)).size;
  }

  it('no olvida un envío anterior sin respuesta o ya guardado', async () => {
    expect(await idsDe(caida(), invalida, GUARDADA)).toBe(1);
    deps.llamar.mockClear();
    expect(await idsDe(GUARDADA, invalida, GUARDADA)).toBe(1);
  });

  it('sin intento anterior, la corregida es otro envío', async () => {
    expect(await idsDe(invalida, GUARDADA)).toBe(2);
  });
});

describe('textos', () => {
  it('no prometen lo que no se puede cumplir', () => {
    expect(T.FIJOS.sinRespuesta).not.toContain('No se va a duplicar');
    expect(T.FIJOS.sinRespuesta).toContain('lista de espera');
    expect(T.FIJOS.pedidoSinBorrar).not.toContain('se carga dos veces');
  });
});

describe('otra carga mientras se guarda', () => {
  it('avisa si es distinta; la misma no dice nada', async () => {
    const flujo = await conModo('pantalla');
    let soltar;
    deps.llamar.mockReturnValueOnce(new Promise((r) => (soltar = r)));
    const primera = flujo.guardar(carga(), 'x');
    await flujo.guardar(carga(), 'x');
    expect(deps.avisar).not.toHaveBeenCalled();
    const r = await flujo.guardar(carga({ clientCardCode: 'C200' }), 'x');
    expect(r.cancelled).toBe(true);
    expect(deps.avisar.mock.calls).toEqual([
      ['Todavía se está guardando otro pedido. Esperá unos segundos.', 5000],
    ]);
    soltar(GUARDADA);
    await primera;
  });
});

describe('con la función real', () => {
  const bo = (qtyOpen) => ({ code: 'CANA1', state: 'BO', qty: qtyOpen, qtyOpen });
  const pedido = (mes, qty) => ({
    clientCardCode: 'C100',
    assignedVendorUid: 'vde-1',
    createdAt: `2026-${mes}-01T00:00:00.000Z`,
    lines: [bo(qty)],
  });
  const auth = { uid: 'vde-1', email: 'vde@example.com', role: 'vendedor' };
  let estado;

  beforeEach(() => {
    estado = {
      app_config: { backorder_carga: { modo: 'pantalla' } },
      pedidos: { sep: pedido('09', 30), nov: pedido('11', 15) },
      revision_waitlist: {},
    };
    const { fbDb } = makeDb(estado);
    // Como el callable: lo que no es JSON no viaja.
    deps.llamar.mockImplementation(async (p) =>
      guardarCargaEsperaCore({ fbDb }, JSON.parse(JSON.stringify(p)), auth)
    );
    deps.abrirPantalla.mockImplementation(async (data) => ({
      decisiones: [{ sku: data.repetidos[0].sku, e: 0, q: 20, xVisto: data.repetidos[0].x }],
      otros: [],
    }));
  });
  const quedan = () =>
    Object.values(estado.pedidos)
      .flatMap((p) => p.lines)
      .filter((l) => l.state === 'BO')
      .reduce((s, l) => s + l.qtyOpen, 0);

  it('45 + 10 que quedan en 20: baja el backorder y no crea orden', async () => {
    const flujo = await conModo('pantalla');
    const r = await flujo.guardar(carga(), 'creacion_manual');
    expect(deps.abrirPantalla.mock.calls[0][0].repetidos[0]).toMatchObject({ x: 45, y: 10 });
    expect(r).toMatchObject({ sinOrden: true, docRef: null, aviso: SIN_ORDEN });
    expect(quedan()).toBe(20);
    expect(estado.revision_waitlist).toEqual({});
  });

  it('con otro producto la orden lleva solo ese, aunque se pierda la respuesta', async () => {
    const flujo = await conModo('pantalla');
    const real = deps.llamar.getMockImplementation();
    let veces = 0;
    deps.llamar.mockImplementation(async (p) => {
      const r = await real(p);
      if (++veces === 2) throw caida();
      return r;
    });
    const pedir = (orderNumber) =>
      carga({
        orderNumber,
        source: 'crear-manual',
        deliveryMethod: 'SUCURSAL',
        items: [
          { code: 'CANA1', desc: 'Producto', qty: 10 },
          { code: 'REEL1', desc: 'Otro', qty: 3 },
        ],
      });
    expect((await flujo.guardar(pedir('801'), 'creacion_manual')).cancelled).toBe(true);
    const r = await flujo.guardar(pedir('802'), 'creacion_manual');
    const ordenes = Object.entries(estado.revision_waitlist);
    expect(ordenes).toHaveLength(1);
    expect(ordenes[0][0]).toBe(r.docRef.id);
    expect(ordenes[0][1]).toMatchObject({ orderNumber: '801', source: 'crear-manual' });
    expect(ordenes[0][1].items.map((i) => [i.code, i.qty])).toEqual([['REEL1', 3]]);
    expect(r).toMatchObject({ repetida: true });
    expect(r.aviso).toContain('ORDEN 801');
    expect(quedan()).toBe(20);
  });

  it.each([
    [10, false],
    [4, true],
  ])('volver a espera dos veces (segunda con %s) deja una sola orden', async (qty, cancelled) => {
    const flujo = await conModo('pantalla');
    const opts = { excluirPedidoId: 'devuelto' };
    const reel = (n) => carga({ items: [{ code: 'REEL1', desc: 'Otro', qty: n }] });
    const a = await flujo.guardar(reel(10), 'creacion_manual', opts);
    const b = await flujo.guardar(reel(qty), 'creacion_manual', opts);
    expect(b.cancelled).toBe(cancelled);
    expect(b.docRef?.id).toBe(cancelled ? undefined : a.docRef.id);
    const ordenes = Object.values(estado.revision_waitlist);
    expect(ordenes).toHaveLength(1);
    expect(ordenes[0].items.map((i) => i.qty)).toEqual([10]);
  });
});

describe('index.html', () => {
  const HTML = readFileSync('index.html', 'utf8');

  it('las cuatro cargas usan el flujo nuevo, con el actual de respaldo', () => {
    const llamada =
      /await \(window\._guardarCargaEspera \|\| window\._createOrUnifyWaitlistPayload\)\(payload, '(\w+)'(.*?)\);/g;
    expect([...HTML.matchAll(llamada)].map((m) => m[1] + m[2])).toEqual([
      'creacion_excel',
      'creacion_manual',
      'creacion_manual, { excluirPedidoId: entry._fsId }',
      'creacion_manual',
    ]);
    expect(HTML).toContain("_createOrUnifyWaitlistPayload(payload, 'creacion_cpst', { batch })");
  });

  it('la pregunta de unificar conserva el texto de siempre', () => {
    const desde = HTML.indexOf('window._textoUnificarEspera = function');
    const codigo = HTML.slice(desde, HTML.indexOf('\n};', desde) + 3);
    const w = {};
    new Function('window', codigo)(w);
    const base =
      'Este cliente ya tiene la ORDEN 1 en lista de espera.\n\n¿Unificar con esa?\n\n' +
      'OK = Unificar (las líneas nuevas se agregan a esa orden; la orden conserva su número, vendedor y fecha original).\n' +
      'Cancelar = no crear nada.';
    expect(w._textoUnificarEspera('ORDEN 1', 0)).toBe(base);
    expect(w._textoUnificarEspera('ORDEN 1', 2)).toBe(
      `${base}\n\nNota: existen 2 orden(es) abierta(s) adicional(es) del mismo cliente (datos pre-§42). Se absorberán en la unificación.`
    );
  });

  it('volver a espera borra el pedido solo después de descartar lo cancelado', () => {
    const desde = HTML.indexOf('{ excluirPedidoId: entry._fsId }');
    const tramo = HTML.slice(desde, HTML.indexOf('.delete()', desde));
    expect(tramo).toContain('if (_uniRes.cancelled) return;');
  });

  it('el Excel sale antes de subir el archivo si no quedó orden', () => {
    const desde = HTML.indexOf("_createOrUnifyWaitlistPayload)(payload, 'creacion_excel')");
    const tramo = HTML.slice(desde, HTML.indexOf('waitlist-excels/', desde));
    expect(tramo).toMatch(/if \(_uniRes\.sinOrden\) \{[\s\S]*?return;/);
  });
});

describe('cargas de index.html en ejecución', () => {
  const HTML = readFileSync('index.html', 'utf8');
  const CLAVE_A = 'x|PROVINCIA|LOCALIDAD|CLIENTE A';
  const CLAVE_B = 'x|PROVINCIA|LOCALIDAD|CLIENTE B';
  const cliente = (name) => ({ name, province: 'PROVINCIA', locName: 'LOCALIDAD', stage: 'draft' });
  const pausa = () => {
    let soltar;
    const espera = new Promise((r) => (soltar = r));
    return { espera, soltar };
  };

  /** Corre la función tal como está en index.html, con lo de afuera simulado. */
  function cargar(nombre, extra) {
    const desde = HTML.indexOf(`window.${nombre} = async function`);
    const codigo = HTML.slice(desde, HTML.indexOf('\n};', desde) + 3);
    const campos = { 'rv-forma-entrega': 'SUCURSAL', 'rv-sucursal-direccion': 'Calle 1' };
    const ctx = {
      document: { getElementById: (id) => ({ value: campos[id] || '' }) },
      firebase: { firestore: { FieldValue: { serverTimestamp: () => CENTINELA } } },
      console: { error() {}, warn() {} },
      currentUser: { uid: 'vde-1', email: 'vde@example.com' },
      _revisionCanUse: () => true,
      confirm: () => true,
      alert: vi.fn(),
      logOp: vi.fn(),
      reserveNextOrderNumber: vi.fn(async () => '801'),
      saveOrders: vi.fn(),
      savePending: vi.fn(),
      showSyncTag: vi.fn(),
      closePedidoModal: vi.fn(),
      _saveDefaultDeliveryFromWaitlist: vi.fn(),
      _guardarCargaEspera: vi.fn(async () => ({ cancelled: false })),
      ...extra,
    };
    ctx.window = ctx;
    vm.runInNewContext(codigo, ctx);
    return ctx;
  }
  const borradores = () => ({
    [CLAVE_A]: [{ code: 'CANA1', desc: 'Producto', qty: 10 }],
    [CLAVE_B]: [{ code: 'REEL1', desc: 'Otro', qty: 3 }],
  });

  describe.each(['reviewDejarEnEspera', 'enviarBorradorAListaEspera'])('%s', (nombre) => {
    const abrir = (extra) =>
      cargar(nombre, {
        orders: borradores(),
        currentOrderKey: CLAVE_A,
        currentOrderClient: cliente('CLIENTE A'),
        ...extra,
      });

    it('si se cambia de pedido mientras reserva el número, carga el que se tocó', async () => {
      const { espera, soltar } = pausa();
      const ctx = abrir({ reserveNextOrderNumber: () => espera });
      const fin = ctx[nombre]();
      ctx.orders[CLAVE_A].push({ code: 'TARDE', qty: 1 });
      ctx.currentOrderKey = CLAVE_B;
      ctx.currentOrderClient = cliente('CLIENTE B');
      soltar('801');
      await fin;
      const [payload] = ctx._guardarCargaEspera.mock.calls[0];
      expect(payload.clientName).toBe('CLIENTE A');
      expect(payload.items.map((i) => i.code)).toEqual(['CANA1']);
      expect(Object.keys(ctx.orders)).toEqual([CLAVE_B]);
      expect(ctx.currentOrderKey).toBe(CLAVE_B);
    });

    it('si otro toque ya lo guardó mientras reservaba, no lo carga de nuevo', async () => {
      const { espera, soltar } = pausa();
      const ctx = abrir({ reserveNextOrderNumber: () => espera });
      const fin = ctx[nombre]();
      delete ctx.orders[CLAVE_A];
      soltar('801');
      await fin;
      expect(ctx._guardarCargaEspera).not.toHaveBeenCalled();
    });
  });

  it.each([
    [true, 0],
    [false, 1],
  ])('a mano, entrega distinta %s: guarda la habitual %s veces', async (entregaDistinta, veces) => {
    const ctx = cargar('reviewDejarEnEspera', {
      orders: borradores(),
      currentOrderKey: CLAVE_A,
      currentOrderClient: cliente('CLIENTE A'),
      _guardarCargaEspera: async () => ({ cancelled: false, repetida: true, entregaDistinta }),
    });
    await ctx.reviewDejarEnEspera();
    expect(ctx._saveDefaultDeliveryFromWaitlist).toHaveBeenCalledTimes(veces);
  });

  it('Excel no guarda como habitual una entrega que no quedó en la orden', () => {
    const desde = HTML.indexOf('window.revisionDejarRecalculando = async');
    expect(HTML.slice(desde, HTML.indexOf('\n};', desde))).toContain(
      'if (!_uniRes.entregaDistinta) _saveDefaultDeliveryFromWaitlist('
    );
  });

  describe('volverAListaEspera', () => {
    const KEY = 'x|PROVINCIA|LOCALIDAD|CLIENTE A';
    const ped = (_fsId, extra) => ({
      ...(_fsId && { _fsId }),
      orderNumber: '500',
      month: '12',
      lines: [{ code: 'CANA1', qty: 10 }],
      ...extra,
    });
    const abrir = (lista, extra = {}) => {
      const borrar = vi.fn(async () => {});
      const ctx = cargar('volverAListaEspera', {
        pending: { [KEY]: lista },
        currentOrderClient: { name: 'CLIENTE A', stage: 'pending', viewKey: KEY, viewIdx: 0 },
        fbDb: { collection: () => ({ doc: (id) => ({ delete: () => borrar(id) }) }) },
        ...extra,
      });
      return { ctx, borrar };
    };

    it('saca el pedido de la lista actual, no de la de antes', async () => {
      const { espera, soltar } = pausa();
      const { ctx } = abrir([ped('a'), ped('b')], { _guardarCargaEspera: () => espera });
      const fin = ctx.volverAListaEspera();
      ctx.pending[KEY] = [ped('nuevo'), ped('a')];
      soltar({ cancelled: false });
      await fin;
      expect(ctx.pending[KEY].map((p) => p._fsId)).toEqual(['nuevo']);
    });

    it('cancelada no borra ni saca el pedido', async () => {
      const { ctx, borrar } = abrir([ped('a')], {
        _guardarCargaEspera: async () => ({ cancelled: true }),
      });
      await ctx.volverAListaEspera();
      expect(borrar).not.toHaveBeenCalled();
      expect(ctx.pending[KEY]).toHaveLength(1);
    });

    describe('si el pedido cambia mientras se guarda', () => {
      const con = (lines, avisoConCambios) => async () => {
        const { espera, soltar } = pausa();
        const { ctx, borrar } = abrir([ped('a')], { _guardarCargaEspera: () => espera });
        const fin = ctx.volverAListaEspera();
        ctx.pending[KEY] = [ped('a', { lines })];
        soltar({ cancelled: false, avisoConCambios });
        await fin;
        return { ctx, borrar };
      };

      it('otra cantidad: avisa y no lo borra', async () => {
        const { ctx, borrar } = await con([{ code: 'CANA1', qty: 12 }], 'cambió')();
        expect(borrar).not.toHaveBeenCalled();
        expect(ctx.pending[KEY]).toHaveLength(1);
        expect(ctx.alert.mock.calls).toEqual([['cambió']]);
        expect(ctx.closePedidoModal).not.toHaveBeenCalled();
      });

      it.each([
        [
          'las mismas unidades repartidas en dos renglones',
          [
            { code: 'CANA1', qty: 4, state: 'ASIG' },
            { code: 'CANA1', qty: 6, state: 'BO' },
            { code: 'REEL1', qty: 0 },
          ],
          'cambió',
        ],
        ['función apagada', [{ code: 'CANA1', qty: 12 }], undefined],
      ])('%s: lo borra como siempre', async (_que, lines, aviso) => {
        const { ctx, borrar } = await con(lines, aviso)();
        expect(borrar).toHaveBeenCalledWith('a');
        expect(ctx.alert).not.toHaveBeenCalled();
      });
    });

    it('sin _fsId sigue sacando por posición', async () => {
      const { ctx } = abrir([ped(''), ped('b')]);
      await ctx.volverAListaEspera();
      expect(ctx.pending[KEY].map((p) => p._fsId)).toEqual(['b']);
    });

    it('un segundo toque que llega con el pedido ya movido no borra ni avisa', async () => {
      const { espera, soltar } = pausa();
      const { ctx, borrar } = abrir([ped('a', { orderNumber: null })], {
        reserveNextOrderNumber: () => espera,
        _guardarCargaEspera: async () => ({ cancelled: false, repetida: true }),
      });
      const fin = ctx.volverAListaEspera();
      delete ctx.pending[KEY];
      soltar('802');
      await fin;
      expect(borrar).not.toHaveBeenCalled();
      expect(ctx.showSyncTag).not.toHaveBeenCalled();
      expect(ctx.closePedidoModal).not.toHaveBeenCalled();
    });

    it('si el borrado falla porque el otro toque ya lo movió, no avisa', async () => {
      const { ctx, borrar } = abrir([ped('a')], {
        _guardarCargaEspera: async () => ({ cancelled: false, repetida: true }),
      });
      borrar.mockImplementation(async () => {
        delete ctx.pending[KEY];
        throw new Error('permission-denied');
      });
      await ctx.volverAListaEspera();
      expect(ctx.alert).not.toHaveBeenCalled();
    });

    it('repetir después de un borrado fallido completa el movimiento', async () => {
      const { ctx, borrar } = abrir([ped('a')], {
        _guardarCargaEspera: async () => ({ cancelled: false, repetida: true }),
      });
      await ctx.volverAListaEspera();
      expect(borrar).toHaveBeenCalledWith('a');
      expect(ctx.pending[KEY]).toBeUndefined();
      expect(ctx.closePedidoModal).toHaveBeenCalled();
    });
  });
});
