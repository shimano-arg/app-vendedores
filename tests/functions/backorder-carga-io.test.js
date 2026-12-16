// Validar backorder al cargar: lecturas, permisos y registro del servidor.
import { describe, expect, it } from 'vitest';
import {
  aplicarBajas,
  armarRegistro,
  leerLibre,
  leerModo,
  leerPedidosCliente,
  puedeBajar,
  validarDecisiones,
} from '../../functions/core/backorder-carga-io.js';
import { PACHI_UIDS } from '../../functions/core/caller-role-gate.js';

// Firestore falso mínimo: documentos por ruta y consultas por colección.
function fakeDb({ docs = {}, pedidos = [], falla = false } = {}) {
  const lecturas = [];
  const db = {
    lecturas,
    collection: (col) => ({
      doc: (id) => ({
        path: `${col}/${id}`,
        get: async () => {
          if (falla) throw new Error('boom');
          const d = docs[`${col}/${id}`];
          return { exists: d !== undefined, data: () => d };
        },
      }),
      where: (campo, op, valor) => ({ col, campo, op, valor }),
    }),
  };
  const tx = {
    get: async (x) => {
      lecturas.push(x);
      if (x.path) {
        const d = docs[x.path];
        return { exists: d !== undefined, data: () => d };
      }
      return {
        docs: pedidos
          .filter((p) => p.clientCardCode === x.valor)
          .map((p) => ({ id: p.id, ref: { path: `pedidos/${p.id}` }, data: () => p })),
      };
    },
  };
  return { db, tx };
}

describe('leerModo', () => {
  const modo = async (docs, opts) => leerModo(fakeDb({ docs, ...opts }).db);
  it('devuelve el modo válido', async () => {
    expect(await modo({ 'app_config/backorder_carga': { modo: 'pantalla' } })).toBe('pantalla');
    expect(await modo({ 'app_config/backorder_carga': { modo: 'exigir' } })).toBe('exigir');
    expect(await modo({ 'app_config/backorder_carga': { modo: 'apagado' } })).toBe('apagado');
  });
  it('ausente, inválido o con error de lectura es apagado', async () => {
    expect(await modo({})).toBe('apagado');
    expect(await modo({ 'app_config/backorder_carga': { modo: 'otro' } })).toBe('apagado');
    expect(await modo({ 'app_config/backorder_carga': {} })).toBe('apagado');
    expect(await modo({}, { falla: true })).toBe('apagado');
  });
});

describe('leerPedidosCliente', () => {
  const pedidos = [
    { id: 'a', clientCardCode: 'C100', lines: [] },
    { id: 'b', clientCardCode: 'C100', closedAt: '2026-01-01', lines: [] },
    { id: 'c', clientCardCode: 'C200', lines: [] },
  ];
  it('devuelve solo los abiertos del cliente, con id y ref', async () => {
    const { db, tx } = fakeDb({ pedidos });
    const r = await leerPedidosCliente(tx, db, ' C100 ');
    expect(r.map((p) => p.id)).toEqual(['a']);
    expect(r[0].ref).toEqual({ path: 'pedidos/a' });
    expect(r[0].clientCardCode).toBe('C100');
  });
  it('un campo id o ref guardado en el documento no pisa los reales', async () => {
    const { db } = fakeDb();
    const docs = [{ id: 'real', ref: 'REF', data: () => ({ id: 'falso', ref: 'x', lines: [] }) }];
    const r = await leerPedidosCliente({ get: async () => ({ docs }) }, db, 'C100');
    expect(r).toEqual([{ id: 'real', ref: 'REF', lines: [] }]);
  });
  it('sin cardCode no lee', async () => {
    const { db, tx } = fakeDb({ pedidos });
    expect(await leerPedidosCliente(tx, db, '  ')).toEqual([]);
    expect(await leerPedidosCliente(tx, db, undefined)).toEqual([]);
    expect(db.lecturas).toHaveLength(0);
  });
});

describe('leerLibre', () => {
  const base = {
    'app_config/stock_snapshot': {
      warehouseBreakdown: JSON.stringify({
        FX4000FC: { 11: 10, 12: 5 },
        abc1: { 11: 3 },
        Z9: { 11: 1 },
      }),
    },
    'app_config/stock_snapshot_app': { asigBySkuApp: { FX4000FC: 4, ABC1: 9 } },
  };
  it('depósito 11 menos asignado, mínimo 0, con SKU normalizado', async () => {
    const { db, tx } = fakeDb({ docs: base });
    const r = await leerLibre(tx, db, ['fx4000fc ', 'ABC1', 'Z9', 'NOEXISTE']);
    expect(r).toEqual({ FX4000FC: 6, ABC1: 0, Z9: 1, NOEXISTE: 0 });
  });
  it('suma lo asignado bajo claves que son el mismo SKU', async () => {
    const docs = {
      ...base,
      'app_config/stock_snapshot_app': { asigBySkuApp: { FX4000FC: 4, 'fx4000fc ': 3 } },
    };
    const { db, tx } = fakeDb({ docs });
    expect((await leerLibre(tx, db, ['FX4000FC'])).FX4000FC).toBe(3);
  });
  it('acepta warehouseBreakdown como objeto', async () => {
    const docs = {
      ...base,
      'app_config/stock_snapshot': { warehouseBreakdown: { FX4000FC: { 11: 7 } } },
    };
    const { db, tx } = fakeDb({ docs });
    expect((await leerLibre(tx, db, ['FX4000FC'])).FX4000FC).toBe(3);
  });
  it('JSON roto o documentos ausentes dan 0', async () => {
    const roto = fakeDb({ docs: { 'app_config/stock_snapshot': { warehouseBreakdown: '{x' } } });
    expect(await leerLibre(roto.tx, roto.db, ['A'])).toEqual({ A: 0 });
    const vacio = fakeDb({});
    expect(await leerLibre(vacio.tx, vacio.db, ['A'])).toEqual({ A: 0 });
  });
});

describe('puedeBajar', () => {
  const sinRoles = async () => null;
  const ped = (extra) => ({ id: 'p', ...extra });
  const llamar = (auth, pedidos, getRoleDoc = sinRoles) =>
    puedeBajar({ auth, pedidos, getRoleDoc });

  it('admin y gerente siempre', async () => {
    const p = [ped({ assignedVendorUid: 'otro' })];
    expect(await llamar({ uid: 'u', role: 'admin' }, p)).toBe(true);
    expect(await llamar({ uid: 'u', role: 'gerente' }, p)).toBe(true);
    expect(await llamar({ uid: 'u', role: 'admin' }, [])).toBe(true);
  });
  it('vendedor: solo si todos los pedidos son suyos por assignedVendorUid', async () => {
    const v = { uid: 'vde-1', role: 'vendedor' };
    expect(
      await llamar(v, [
        ped({ assignedVendorUid: 'vde-1', ownerUid: 'otro' }),
        ped({ assignedVendorUid: 'vde-1' }),
      ])
    ).toBe(true);
    expect(
      await llamar(v, [ped({ assignedVendorUid: 'vde-1' }), ped({ assignedVendorUid: 'x' })])
    ).toBe(false);
    expect(await llamar(v, [ped({ ownerUid: 'vde-1' })])).toBe(false);
  });
  it('vendedor: las órdenes en espera con el SKU también tienen que ser suyas', async () => {
    const con = (role, ...uids) =>
      puedeBajar({
        auth: { uid: 'vde-1', role },
        pedidos: [],
        esperas: uids.map((assignedVendorUid) => ({ assignedVendorUid })),
        getRoleDoc: sinRoles,
      });
    expect(await con('vendedor', 'vde-1')).toBe(true);
    expect(await con('vendedor', 'vde-1', 'vde-9')).toBe(false);
    expect(await con('vendedor', undefined)).toBe(false);
    expect(await con('gerente', 'vde-9')).toBe(true);
  });
  it('vendedor sin pedidos: nada ajeno que bajar', async () => {
    expect(await llamar({ uid: 'vde-1', role: 'vendedor' }, [])).toBe(true);
  });
  it('PACHI nunca', async () => {
    const uid = PACHI_UIDS[0];
    expect(await llamar({ uid, role: 'vendedor' }, [ped({ assignedVendorUid: uid })])).toBe(false);
    expect(await llamar({ uid, role: 'vendedor' }, [])).toBe(false);
  });
  it('interno: todos en su alcance', async () => {
    const i = { uid: 'int-1', role: 'interno' };
    expect(await llamar(i, [ped({ ownerUid: 'int-1' }), ped({ createdByUid: 'int-1' })])).toBe(
      true
    );
    expect(await llamar(i, [ped({ ownerUid: 'int-1' }), ped({ ownerUid: 'otro' })])).toBe(false);
    expect(await llamar(i, [])).toBe(true);
  });
  it('sin uid válido nadie puede, ni admin', async () => {
    for (const uid of [undefined, null, '', '  ', 7]) {
      expect(await llamar({ uid, role: 'admin' }, [])).toBe(false);
      expect(await llamar({ uid, role: 'vendedor' }, [ped({ assignedVendorUid: uid })])).toBe(
        false
      );
    }
  });
  it('rol desconocido no puede', async () => {
    expect(await llamar({ uid: 'u', role: 'lector' }, [])).toBe(false);
  });
});

describe('validarDecisiones', () => {
  const rep = (sku, p, w, y, libre = 100) => ({ sku, p, w, x: p + w, y, libre });
  const otro = (sku, p, w) => ({ sku, p, w, x: p + w, y: 0, libre: 0 });
  const filas = {
    repetidos: [rep('A1', 5, 0, 2), rep('B2', 3, 2, 4, 1)],
    otros: [otro('C3', 4, 2)],
  };
  const permisos = { A1: true, B2: true, C3: true };
  const dec = (sku, e, q, xVisto) => ({ sku, e, q, xVisto });
  const val = (decisiones, otros = [], p = permisos, f = filas) =>
    validarDecisiones({ filas: f, decisiones, otros, permisos: p });

  it('ok: arma resueltas', () => {
    const r = val([dec('a1 ', 0, 7, 5), dec('B2', 1, 4, 5)], [{ sku: 'C3', q: 1, xVisto: 6 }]);
    expect(r.ok).toBe(true);
    expect(r.resueltas.repetidos).toEqual([
      { sku: 'A1', x: 5, y: 2, e: 0, q: 7, n: 2, qtyRenglon: 2, quitarDePedidos: 0 },
      { sku: 'B2', x: 5, y: 4, e: 1, q: 4, n: 2, qtyRenglon: 2, quitarDePedidos: 0 },
    ]);
    // 5 a quitar: primero 2 de la espera, luego 3 de pedidos
    expect(r.resueltas.otros).toEqual([
      { sku: 'C3', x: 6, q: 1, quitarDePedidos: 3, quitarDeEspera: 2 },
    ]);
  });
  it('otros con q igual a x es no-op y se descarta', () => {
    const r = val([dec('A1', 0, 5, 5), dec('B2', 0, 5, 5)], [{ sku: 'C3', q: 6, xVisto: 6 }]);
    expect(r.ok).toBe(true);
    expect(r.resueltas.otros).toEqual([]);
  });
  it('falta un SKU: REQUIRED', () => {
    const r = val([dec('A1', 0, 5, 5)]);
    expect(r).toEqual({ ok: false, errorCode: 'BO_DECISION_REQUIRED', skus: ['B2'] });
  });
  it('xVisto distinto: STALE', () => {
    const r = val([dec('A1', 0, 5, 4), dec('B2', 0, 5, 5)]);
    expect(r).toEqual({ ok: false, errorCode: 'BO_DECISION_STALE', skus: ['A1'] });
  });
  it('e mayor que el libre actual: STALE', () => {
    const r = val([dec('A1', 0, 5, 5), dec('B2', 2, 0, 5)]);
    expect(r).toEqual({ ok: false, errorCode: 'BO_DECISION_STALE', skus: ['B2'] });
  });
  it('bajar sin permiso: INVALID', () => {
    const r = val([dec('A1', 0, 3, 5), dec('B2', 0, 5, 5)], [], { ...permisos, A1: false });
    expect(r).toEqual({ ok: false, errorCode: 'BO_DECISION_INVALID', skus: ['A1'] });
  });
  it('sin permiso pero sin bajar: ok', () => {
    const r = val([dec('A1', 0, 7, 5), dec('B2', 0, 5, 5)], [], {
      A1: false,
      B2: false,
      C3: false,
    });
    expect(r.ok).toBe(true);
  });
  it('numeros inválidos o mayores a lo posible: INVALID', () => {
    for (const malo of [
      dec('A1', -1, 5, 5),
      dec('A1', 0.5, 5, 5),
      dec('A1', '0', 5, 5),
      dec('A1', 0, 8, 5),
    ]) {
      const r = val([malo, dec('B2', 0, 5, 5)]);
      expect(r).toEqual({ ok: false, errorCode: 'BO_DECISION_INVALID', skus: ['A1'] });
    }
  });
  it('otros: q mayor a x es INVALID; sin permiso y q menor a x es INVALID', () => {
    const base = [dec('A1', 0, 5, 5), dec('B2', 0, 5, 5)];
    expect(val(base, [{ sku: 'C3', q: 7, xVisto: 6 }])).toEqual({
      ok: false,
      errorCode: 'BO_DECISION_INVALID',
      skus: ['C3'],
    });
    expect(val(base, [{ sku: 'C3', q: 2, xVisto: 6 }], { ...permisos, C3: false })).toEqual({
      ok: false,
      errorCode: 'BO_DECISION_INVALID',
      skus: ['C3'],
    });
  });
  it('otros con SKU que no está en filas.otros: STALE; xVisto distinto: STALE', () => {
    const base = [dec('A1', 0, 5, 5), dec('B2', 0, 5, 5)];
    expect(val(base, [{ sku: 'ZZ', q: 1, xVisto: 3 }])).toEqual({
      ok: false,
      errorCode: 'BO_DECISION_STALE',
      skus: ['ZZ'],
    });
    expect(val(base, [{ sku: 'C3', q: 1, xVisto: 5 }]).errorCode).toBe('BO_DECISION_STALE');
  });
  it('decisión de un SKU que no es repetido: STALE', () => {
    const r = val([dec('A1', 0, 5, 5), dec('B2', 0, 5, 5), dec('C3', 0, 1, 6)]);
    expect(r).toEqual({ ok: false, errorCode: 'BO_DECISION_STALE', skus: ['C3'] });
  });
  it('SKU duplicado en decisiones u otros: INVALID', () => {
    const base = [dec('A1', 0, 5, 5), dec('B2', 0, 5, 5)];
    expect(val([...base, dec('a1', 0, 5, 5)])).toEqual({
      ok: false,
      errorCode: 'BO_DECISION_INVALID',
      skus: ['A1'],
    });
    const o = { sku: 'C3', q: 1, xVisto: 6 };
    expect(val(base, [o, { ...o, sku: 'c3' }]).errorCode).toBe('BO_DECISION_INVALID');
  });
  it('precedencia: REQUIRED, luego STALE, luego INVALID', () => {
    // A1 inválido, B2 sin decidir: gana REQUIRED
    expect(val([dec('A1', 0, 8, 5)]).errorCode).toBe('BO_DECISION_REQUIRED');
    // A1 inválido, B2 vencido: gana STALE
    expect(val([dec('A1', 0, 8, 5), dec('B2', 0, 5, 9)])).toEqual({
      ok: false,
      errorCode: 'BO_DECISION_STALE',
      skus: ['B2'],
    });
  });
  it('lista todos los SKUs del tipo informado', () => {
    const r = val([]);
    expect(r.skus).toEqual(['A1', 'B2']);
  });
});

describe('armarRegistro', () => {
  const cambios = [
    { sku: 'A1', x: 5, y: 2, e: 0, q: 7, quitado: [{ pedidoId: 'p1', unidades: 2 }] },
    { sku: 'B2', x: 3, y: 1, e: 1, q: 3 },
    null,
  ];
  it('arma el documento sin undefined', () => {
    const r = armarRegistro({
      userUid: 'u1',
      cardCode: ' C100 ',
      via: 'directo',
      requestId: 'req-1',
      timestamp: 'TS',
      cambios,
    });
    expect(r).toEqual({
      type: 'backorder_carga',
      userUid: 'u1',
      cardCode: 'C100',
      via: 'directo',
      requestId: 'req-1',
      timestamp: 'TS',
      cambios: [
        { sku: 'A1', x: 5, y: 2, e: 0, q: 7, quitado: [{ pedidoId: 'p1', unidades: 2 }] },
        { sku: 'B2', x: 3, y: 1, e: 1, q: 3, quitado: [] },
      ],
    });
    expect(JSON.stringify(r)).not.toContain('undefined');
    expect(Object.values(r).every((v) => v !== undefined)).toBe(true);
  });
  it('omite campos ausentes en vez de dejar undefined', () => {
    const r = armarRegistro({ userUid: 'u1', cardCode: 'C1', cambios: [] });
    expect(Object.keys(r).sort()).toEqual(['cambios', 'cardCode', 'type', 'userUid']);
  });
  it('nunca deja undefined, tampoco anidado', () => {
    const r = armarRegistro({
      userUid: undefined,
      cardCode: 'C1',
      cambios: [{ sku: 'A1', x: 5, quitado: [{ pedidoId: 'p1', unidades: undefined }] }],
    });
    expect(r).toStrictEqual({
      type: 'backorder_carga',
      cardCode: 'C1',
      cambios: [{ sku: 'A1', x: 5, quitado: [{ pedidoId: 'p1' }] }],
    });
  });
});

describe('aplicarBajas', () => {
  const meta = { at: '2026-12-15T10:00:00.000Z', by: 'v@example.com', requestId: 'req-00001' };
  const bo = (code, qtyOpen, extra = {}) => ({
    code,
    state: 'BO',
    qty: qtyOpen,
    qtyOpen,
    ...extra,
  });
  const pedidos = () => [
    {
      id: 'sep',
      ref: 'ref-sep',
      createdAt: '2026-09-01T00:00:00Z',
      repartoHistory: [{ sku: 'VIEJO' }],
      lines: [bo('A1', 30), bo('B2', 4)],
    },
    {
      id: 'nov',
      ref: 'ref-nov',
      createdAt: '2026-11-01T00:00:00Z',
      lines: [bo('a1 ', 10), bo('A1', 5), bo('B2', 2), { ...bo('A1', 9), state: 'ASIG' }],
    },
  ];

  it('compone varios SKUs sobre el mismo pedido, con historial por SKU', () => {
    const entrada = pedidos();
    const r = aplicarBajas({
      pedidos: entrada,
      bajas: [
        { sku: 'A1', quitar: 25 },
        { sku: 'b2', quitar: 2 },
      ],
      meta,
    });
    expect(r.ok).toBe(true);
    expect([...r.porPedido.keys()].sort()).toEqual(['nov', 'sep']);
    const nov = r.porPedido.get('nov');
    expect(nov.ref).toBe('ref-nov');
    expect(nov.lines.map((l) => [l.state, l.qtyOpen])).toEqual([
      ['cancelled', 0],
      ['cancelled', 0],
      ['cancelled', 0],
      ['ASIG', 9],
    ]);
    const comun = { type: 'bo-carga', ...meta };
    expect(nov.historial).toEqual([
      { sku: 'A1', delta: -15, baselineBefore: 15, newQty: 0, ...comun },
      { sku: 'B2', delta: -2, baselineBefore: 2, newQty: 0, ...comun },
    ]);
    const sep = r.porPedido.get('sep');
    expect(sep.lines.map((l) => l.qtyOpen)).toEqual([20, 4]);
    expect(sep.historial).toEqual([
      { sku: 'VIEJO' },
      { sku: 'A1', delta: -10, baselineBefore: 30, newQty: 20, ...comun },
    ]);
    expect(r.quitado).toEqual({
      A1: [
        { pedidoId: 'nov', unidades: 15 },
        { pedidoId: 'sep', unidades: 10 },
      ],
      B2: [{ pedidoId: 'nov', unidades: 2 }],
    });
    expect(entrada).toEqual(pedidos()); // no muta
  });
  it('si no se pueden quitar todas las unidades, no devuelve cambios', () => {
    const bajas = [
      { sku: 'A1', quitar: 46 },
      { sku: 'B2', quitar: 1 },
      { sku: 'ZZ', quitar: 1 },
    ];
    expect(aplicarBajas({ pedidos: pedidos(), bajas, meta })).toEqual({
      ok: false,
      skus: ['A1', 'ZZ'],
    });
  });
  it('quitar 0 no toca nada', () => {
    const r = aplicarBajas({ pedidos: pedidos(), bajas: [{ sku: 'A1', quitar: 0 }], meta });
    expect(r.ok && r.porPedido.size).toBe(0);
    expect(r.quitado).toEqual({});
  });
});
