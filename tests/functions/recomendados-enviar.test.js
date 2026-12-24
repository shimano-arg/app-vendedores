// Pasar un pedido recomendado a la lista de espera, de punta a punta sobre un
// Firestore falso: consulta, envío, orden y registro.
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { guardarCargaEsperaCore } from '../../functions/core/guardar-carga-espera-core.js';
import { consultarRecomendados } from '../../functions/core/recomendados-consulta-core.js';
import { makeDb } from '../fixtures/firestore-falso.js';

const AHORA = Date.parse('2026-12-15T15:00:00Z');
const REC = 'rec-20261215-C1-zona';
const EVENTO = `${REC}-enviado`;
const linea = (sku) => ({
  sku,
  desc: `REEL ${sku}`,
  cantidad: 4,
  precio: 100000,
  importe: 400000,
  motivo: 'x',
});
const enEspera = (extra = {}) => ({
  clientCardCode: 'C1',
  clientName: 'CASA UNO SRL',
  orderNumber: '700',
  ownerUid: 'ana',
  assignedVendorUid: 'ana',
  vendorAssigned: 'ANA',
  createdAt: '2026-12-01T00:00:00.000Z',
  items: [{ code: 'Z', desc: 'Otro', qty: 1 }],
  ...extra,
});

let estado;
let db;
let ahora;
let stock;
let facturadoDelMes;
beforeEach(() => {
  ahora = AHORA;
  stock = { A: 50, B: 50, C: 50, D: 50, E: 50 };
  facturadoDelMes = vi.fn(async () => ({ clientes: [], kpis: { ars: 0 } }));
  estado = {
    app_config: {
      feature_flags: { pedidos_recomendados_enabled: true },
      recomendados_config: { pilotos: ['*'] },
      backorder_carga: { modo: 'pantalla' },
      stock_snapshot: { warehouseBreakdown: '{}' },
      price_list: { prices: { A: 100000, B: 100000, C: 100000, D: 100000, E: 100000 } },
    },
    roles: {
      ana: { role: 'vendedor', vendor: 'ANA', email: 'ana@example.com' },
      beto: { role: 'vendedor', vendor: 'BETO', email: 'beto@example.com' },
      jefe: { role: 'gerente', email: 'jefe@example.com' },
    },
    counters: { orderNumber: { value: 800 } },
    client_master: {
      m1: {
        sapCardCode: 'C1',
        clientName: 'CASA UNO SRL',
        vendor: 'ANA',
        defaultDelivery: { tipo: 'SUCURSAL', sucursalDireccion: 'Calle 1' },
      },
    },
    revision_waitlist: {},
    pedidos: {},
    pedidos_recomendados: {
      C1: {
        cardCode: 'C1',
        assignedVendor: 'ANA',
        fecha: '2026-12-15',
        calculadoAt: '2026-12-15T08:00:00.000Z',
        nombre: 'Casa Uno',
        razonSocial: 'CASA UNO SRL',
        localidad: 'Ejemplo',
        provincia: 'Prueba',
        total: 2000000,
        zona: {
          recId: REC,
          total: 1200000,
          texto: ['a'],
          lineas: ['A', 'B', 'C'].map(linea),
          suplentes: [],
        },
        historial: {
          recId: 'rec-20261215-C1-historial',
          total: 800000,
          texto: ['b'],
          lineas: ['D', 'E'].map(linea),
          suplentes: [],
        },
      },
    },
  };
  db = makeDb(estado);
});

const pedir = (uid, data) =>
  consultarRecomendados(
    {
      db: db.fbDb,
      getUserRole: async (u) => estado.roles[u],
      stockEnVivo: async () => stock,
      facturadoDelMes,
      now: () => ahora,
    },
    { auth: { uid, token: { email: `${uid}@example.com`, name: uid } }, data }
  );
const enviar = (uid = 'ana', total = 1200000, tipo = 'zona') =>
  pedir(uid, { accion: 'enviar', cardCode: 'C1', tipo, total });
const ordenes = () => Object.values(estado.revision_waitlist);
const evento = () => estado.pedidos_recomendados_eventos?.[EVENTO];

describe('enviar a la lista de espera', () => {
  it('crea la orden con la marca, el vendedor del cliente y su entrega habitual', async () => {
    expect(await enviar('jefe')).toEqual({ ok: true, orden: '801', sumado: false });
    const [w] = ordenes();
    expect(ordenes()).toHaveLength(1);
    expect(w).toMatchObject({
      clientName: 'CASA UNO SRL',
      clientCardCode: 'C1',
      orderNumber: '801',
      vendorAssigned: 'ANA',
      assignedVendorUid: 'ana',
      cargadoPorUid: 'jefe',
      deliveryMethod: 'SUCURSAL',
      deliveryDetails: { sucursalDireccion: 'Calle 1' },
    });
    expect(w.items.map((i) => [i.code, i.qty])).toEqual([
      ['A', 4],
      ['B', 4],
      ['C', 4],
    ]);
    expect(w.recomendados.map((m) => [m.recId, m.sku, m.qty])).toEqual(
      ['A', 'B', 'C'].map((s) => [REC, s, 4])
    );
    expect(evento()).toMatchObject({
      estado: 'enviado',
      orderNumber: '801',
      total: 1200000,
      uid: 'jefe',
      origen: 'zona',
    });
  });

  it('si el cliente tiene una orden abierta, suma ahí y conserva lo que tenía', async () => {
    estado.revision_waitlist.w1 = enEspera();
    expect(await enviar()).toEqual({ ok: true, orden: '700', sumado: true });
    expect(ordenes()).toHaveLength(1);
    expect(
      ordenes()[0]
        .items.map((i) => i.code)
        .sort()
    ).toEqual(['A', 'B', 'C', 'Z']);
    expect(ordenes()[0].recomendados).toHaveLength(3);
    expect(ordenes()[0].source).toBeUndefined();
  });

  it('el segundo pedido se suma a la misma orden, y cada uno queda anotado', async () => {
    expect(await enviar()).toEqual({ ok: true, orden: '801', sumado: false });
    expect(await enviar('ana', 800000, 'historial')).toEqual({
      ok: true,
      orden: '801',
      sumado: true,
    });
    expect(ordenes()).toHaveLength(1);
    expect(
      ordenes()[0]
        .items.map((i) => `${i.code}${i.qty}`)
        .sort()
    ).toEqual(['A4', 'B4', 'C4', 'D4', 'E4']);
    const { zona, historial } = estado.pedidos_recomendados.C1;
    expect([zona.enviado.sumado, historial.enviado.sumado]).toEqual([false, true]);
    expect(zona.lineas).toHaveLength(3);
    // Repetir cualquiera de los dos no agrega nada.
    await enviar();
    await enviar('ana', 800000, 'historial');
    expect(ordenes()[0].items.every((i) => i.qty === 4)).toBe(true);
  });

  it('si la orden abierta es de otro vendedor, no la toca y lo explica', async () => {
    estado.revision_waitlist.w1 = enEspera({ ownerUid: 'beto', assignedVendorUid: 'beto' });
    const r = await enviar();
    expect(r.ok).toBe(false);
    expect(r.mensaje).toMatch(/la cargó otra persona/);
    expect(ordenes()).toHaveLength(1);
    expect(ordenes()[0].items).toEqual(enEspera().items);
    expect(evento()).toBeUndefined();
  });

  it('tocar dos veces, o dos personas, deja una sola orden', async () => {
    const rs = await Promise.all([enviar('ana'), enviar('jefe')]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(rs.find((r) => !r.ok).mensaje).toMatch(/ya se está enviando/);
    ahora += 5 * 60 * 1000;
    expect(await enviar('jefe')).toMatchObject({ ok: true, orden: '801' });
    expect(ordenes()).toHaveLength(1);
    expect(ordenes()[0].items.every((i) => i.qty === 4)).toBe(true);
  });

  it('si se cortó después de guardar, al reintentar lo anota sin repetir', async () => {
    await enviar();
    Object.assign(evento(), { estado: 'enviando' });
    estado.pedidos_recomendados_eventos[EVENTO].estado = 'enviando';
    delete estado.pedidos_recomendados.C1.zona.enviado;
    ahora += 5 * 60 * 1000;
    expect(await enviar()).toEqual({ ok: true, orden: '801', sumado: false });
    expect(evento().estado).toBe('enviado');
    expect(ordenes()).toHaveLength(1);
    expect(estado.counters.orderNumber.value).toBe(801);
  });

  it('si se cortó antes de guardar, al rato se puede volver a enviar', async () => {
    estado.pedidos_recomendados_eventos = {
      [EVENTO]: {
        tipo: 'enviado',
        estado: 'enviando',
        at: new Date(AHORA).toISOString(),
        uid: 'jefe',
      },
    };
    expect((await enviar()).ok).toBe(false);
    ahora += 5 * 60 * 1000;
    expect(await enviar()).toMatchObject({ ok: true });
    expect(evento().uid).toBe('ana');
  });

  it('si el stock cambió no envía: devuelve cómo quedó', async () => {
    stock.A = 1;
    const r = await enviar();
    expect(r).toMatchObject({ cambio: true, total: 900000 });
    expect(r.lineas[0]).toMatchObject({ sku: 'A', cantidad: 1 });
    expect(ordenes()).toHaveLength(0);
    expect(evento()).toBeUndefined();
    expect(estado.counters.orderNumber.value).toBe(800);
    expect(await enviar('ana', r.total)).toMatchObject({ ok: true });
  });

  it('sin stock de nada no envía', async () => {
    stock = { A: 0, B: 0, C: 0 };
    expect(await enviar('ana', 0)).toMatchObject({ cambio: true, lineas: [] });
    expect(ordenes()).toHaveLength(0);
  });

  it('no deja enviar un cliente ajeno', async () => {
    await expect(enviar('beto')).rejects.toMatchObject({ code: 'not-found' });
    expect(ordenes()).toHaveLength(0);
  });

  it('después de enviar, la lista y el pedido lo muestran', async () => {
    await enviar();
    const lista = await pedir('jefe', { accion: 'lista' });
    expect(lista.pedidos[0]).toMatchObject({ zona: { orden: '801' }, historial: { orden: null } });
    const r = await pedir('ana', { accion: 'detalle', cardCode: 'C1', tipo: 'zona' });
    expect(r).toMatchObject({ orden: '801', sumado: false, total: 1200000 });
    expect(r.lineas).toHaveLength(3);
  });
});

it('el navegador no puede ponerse la marca al guardar una carga', async () => {
  await guardarCargaEsperaCore(
    { fbDb: db.fbDb, now: () => new Date(AHORA) },
    {
      requestId: 'req-00000001',
      sourceLabel: 'creacion_manual',
      recomendados: [{ recId: 'x', sku: 'A' }],
      orden: {
        clientName: 'X',
        clientCardCode: 'C9',
        orderNumber: '1',
        recomendados: [{ recId: 'x', sku: 'A' }],
        items: [{ code: 'A', desc: 'A', qty: 1, recomendados: [1] }],
      },
    },
    { uid: 'ana', email: 'ana@example.com', role: 'vendedor' }
  );
  expect(ordenes()).toHaveLength(1);
  expect(JSON.stringify(ordenes())).not.toContain('recomendados');
});

describe('resumen', () => {
  const facturaDeA = async ({ mes }) => ({
    kpis: { ars: 5000000 },
    clientes:
      mes === 12
        ? [
            {
              cardCode: 'C1',
              skus: [{ sku: 'A', facturas: [{ fecha: '2026-12-16', uds: 4, ars: 380000 }] }],
            },
          ]
        : [],
  });
  /** Lo que hace la confirmación: el pedido se lleva la marca y la orden se borra. */
  const confirmar = (extra = {}) => {
    const [[id, orden]] = Object.entries(estado.revision_waitlist);
    estado.pedidos.p1 = { clientCardCode: 'C1', recomendados: orden.recomendados, ...extra };
    delete estado.revision_waitlist[id];
  };

  it('mide lo enviado contra lo facturado, y cada vendedor ve lo suyo', async () => {
    await enviar();
    confirmar({ closedAt: '2026-12-16T12:00:00.000Z', closedReason: 'all_invoiced' });
    facturadoDelMes.mockImplementation(facturaDeA);
    const r = await pedir('jefe', { accion: 'resumen' });
    expect(r).toEqual({
      enviados: 1,
      montoEnviado: 1200000,
      pedidosFacturados: 1,
      facturado: 380000,
      totalDelMes: 5000000,
    });
    expect(facturadoDelMes.mock.calls.map(([x]) => x)).toEqual([
      { anio: 2026, mes: 12 },
      { anio: 2026, mes: 11 },
    ]);
    expect(await pedir('beto', { accion: 'resumen' })).toMatchObject({ enviados: 0 });
  });

  it('en espera, borrado sin confirmar o con el pedido eliminado no suma como facturado', async () => {
    facturadoDelMes.mockImplementation(facturaDeA);
    estado.pedidos.otro = { clientCardCode: 'C1', closedAt: null };
    const facturado = async () => (await pedir('jefe', { accion: 'resumen' })).facturado;
    await enviar();
    expect(await facturado()).toBe(0);
    const espera = { ...estado.revision_waitlist };
    for (const id of Object.keys(espera)) delete estado.revision_waitlist[id];
    expect(await facturado()).toBe(0);
    Object.assign(estado.revision_waitlist, espera);
    confirmar();
    expect(await facturado()).toBe(380000);
    delete estado.pedidos.p1;
    expect(await facturado()).toBe(0);
  });

  it('sin envíos no consulta las ventas', async () => {
    expect(await pedir('jefe', { accion: 'resumen' })).toMatchObject({ enviados: 0, facturado: 0 });
    expect(facturadoDelMes).not.toHaveBeenCalled();
  });
});

it('el envío no usa nada que escriba en SAP', () => {
  for (const f of ['enviar', 'consulta', 'medicion']) {
    const importa = readFileSync(`functions/core/recomendados-${f}-core.js`, 'utf8').match(
      /from '.*'/g
    );
    expect(importa.join()).not.toMatch(/sap|service-layer|sl-/i);
  }
});
