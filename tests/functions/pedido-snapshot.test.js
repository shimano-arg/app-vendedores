import { describe, expect, it, vi } from 'vitest';
import {
  aggregateForSku,
  aggregateManySkus,
  extractAffectedSkus,
  lineReservesStock,
  readSyncMode,
  recalcSnapshotForSkus,
  recalcularVigentes,
} from '../../functions/core/pedido-snapshot-core.js';

function makeFakeFbDb(initialState = {}) {
  const store = {
    syncState: initialState.syncState || null,
    pedidos: initialState.pedidos || [],
    snapshots: {},
  };
  const writes = [];
  return {
    _writes: writes,
    _store: store,
    doc(path) {
      return {
        async get() {
          if (path === 'app_config/sap_sync_state') {
            return { exists: !!store.syncState, data: () => store.syncState || {} };
          }
          // v558+: snapshot doc reads (para stale key cleanup)
          if (store.snapshots[path]) {
            return { exists: true, data: () => store.snapshots[path] };
          }
          return { exists: false, data: () => ({}) };
        },
        async set(data, opts) {
          store.snapshots[path] = { ...(store.snapshots[path] || {}), ...data };
          writes.push({ type: 'set', path, data, opts });
        },
        async update(data) {
          // Fake update: guarda tal cual con keys dotted paths (los tests aserten
          // directamente sobre esas keys). Suficiente para verificar el shape.
          store.snapshots[path] = { ...(store.snapshots[path] || {}), ...data };
          writes.push({ type: 'update', path, data });
        },
      };
    },
    collection(name) {
      return {
        where(field, op, value) {
          return {
            async get() {
              if (name !== 'pedidos') return { forEach: () => {} };
              const filtered = store.pedidos.filter((p) => {
                if (field === 'closedAt' && op === '==' && value === null) {
                  return !p.data.closedAt;
                }
                return true;
              });
              return {
                forEach(cb) {
                  for (const p of filtered) cb({ id: p.id, data: () => p.data });
                },
              };
            },
          };
        },
      };
    },
  };
}

describe('extractAffectedSkus', () => {
  it('union de before y after lines', () => {
    const before = {
      lines: [
        { code: 'A', state: 'BO' },
        { code: 'B', state: 'ASIG' },
      ],
    };
    const after = {
      lines: [
        { code: 'B', state: 'ASIG' },
        { code: 'C', state: 'BO' },
      ],
    };
    const skus = extractAffectedSkus(before, after);
    expect(Array.from(skus).sort()).toEqual(['A', 'B', 'C']);
  });

  it('ignora state=legacy', () => {
    const after = {
      lines: [
        { code: 'X', state: 'legacy' },
        { code: 'Y', state: 'BO' },
      ],
    };
    const skus = extractAffectedSkus(null, after);
    expect(Array.from(skus)).toEqual(['Y']);
  });

  it('normaliza SKU a upper', () => {
    const after = { lines: [{ code: 'sku-x', state: 'BO' }] };
    const skus = extractAffectedSkus(null, after);
    expect(Array.from(skus)).toEqual(['SKU-X']);
  });

  it('vacio si ambos undefined', () => {
    const skus = extractAffectedSkus(null, null);
    expect(skus.size).toBe(0);
  });
});

describe('aggregateForSku', () => {
  it('suma BO + ASIG separados', () => {
    const pedidos = [
      {
        clientCardCode: 'C001',
        closedAt: null,
        transferidoSAP: { via: 'service_layer_auto' },
        lines: [{ code: 'SKU-X', qtyOpen: 5, state: 'BO' }],
      },
      {
        clientCardCode: 'C002',
        closedAt: null,
        transferidoSAP: { via: 'service_layer_auto' },
        lines: [{ code: 'SKU-X', qtyOpen: 3, state: 'ASIG' }],
      },
      {
        clientCardCode: 'C003',
        closedAt: null,
        transferidoSAP: { via: 'service_layer_auto' },
        lines: [{ code: 'SKU-X', qtyOpen: 2, state: 'ASIG' }],
      },
    ];
    const r = aggregateForSku(pedidos, 'SKU-X');
    expect(r.bo).toBe(5);
    expect(r.asig).toBe(5);
    expect(r.asigByClient.get('C002')).toBe(3);
    expect(r.asigByClient.get('C003')).toBe(2);
  });

  it('excluye pedidos cerrados', () => {
    const pedidos = [
      {
        closedAt: '2026-08-01',
        transferidoSAP: { via: 'service_layer_auto' },
        lines: [{ code: 'X', qtyOpen: 5, state: 'BO' }],
      },
      {
        closedAt: null,
        transferidoSAP: { via: 'service_layer_auto' },
        lines: [{ code: 'X', qtyOpen: 3, state: 'BO' }],
      },
    ];
    const r = aggregateForSku(pedidos, 'X');
    expect(r.bo).toBe(3);
  });

  it('excluye state=legacy y state=confirmed', () => {
    const pedidos = [
      {
        closedAt: null,
        transferidoSAP: { via: 'service_layer_auto' },
        lines: [{ code: 'X', qtyOpen: 10, state: 'legacy' }],
      },
      {
        closedAt: null,
        transferidoSAP: { via: 'service_layer_auto' },
        lines: [{ code: 'X', qtyOpen: 20, state: 'confirmed' }],
      },
      {
        closedAt: null,
        transferidoSAP: { via: 'service_layer_auto' },
        lines: [{ code: 'X', qtyOpen: 5, state: 'BO' }],
      },
    ];
    const r = aggregateForSku(pedidos, 'X');
    expect(r.bo).toBe(5);
    expect(r.asig).toBe(0);
  });

  it('acumula ASIG del mismo cliente en varios pedidos', () => {
    const pedidos = [
      {
        clientCardCode: 'C1',
        closedAt: null,
        transferidoSAP: { via: 'service_layer_auto' },
        lines: [{ code: 'X', qtyOpen: 3, state: 'ASIG' }],
      },
      {
        clientCardCode: 'C1',
        closedAt: null,
        transferidoSAP: { via: 'service_layer_auto' },
        lines: [{ code: 'X', qtyOpen: 4, state: 'ASIG' }],
      },
    ];
    const r = aggregateForSku(pedidos, 'X');
    expect(r.asigByClient.get('C1')).toBe(7);
  });

  it('v567: boByClient traquea state=BO por cardCode', () => {
    const pedidos = [
      {
        clientCardCode: 'C001',
        closedAt: null,
        transferidoSAP: { via: 'service_layer_auto' },
        lines: [{ code: 'X', qtyOpen: 5, state: 'BO' }],
      },
      {
        clientCardCode: 'C002',
        closedAt: null,
        transferidoSAP: { via: 'service_layer_auto' },
        lines: [{ code: 'X', qtyOpen: 3, state: 'BO' }],
      },
      {
        clientCardCode: 'C001',
        closedAt: null,
        transferidoSAP: { via: 'service_layer_auto' },
        lines: [{ code: 'X', qtyOpen: 2, state: 'BO' }],
      },
    ];
    const r = aggregateForSku(pedidos, 'X');
    expect(r.bo).toBe(10);
    expect(r.boByClient.get('C001')).toBe(7);
    expect(r.boByClient.get('C002')).toBe(3);
  });

  it('v567: boByClient ignora ASIG y viceversa', () => {
    const pedidos = [
      {
        clientCardCode: 'C001',
        closedAt: null,
        transferidoSAP: { via: 'service_layer_auto' },
        lines: [{ code: 'X', qtyOpen: 5, state: 'BO' }],
      },
      {
        clientCardCode: 'C001',
        closedAt: null,
        transferidoSAP: { via: 'service_layer_auto' },
        lines: [{ code: 'X', qtyOpen: 3, state: 'ASIG' }],
      },
    ];
    const r = aggregateForSku(pedidos, 'X');
    expect(r.boByClient.get('C001')).toBe(5);
    expect(r.asigByClient.get('C001')).toBe(3);
  });

  // v976 (2026-09-17): filtro por lineReservesStock — ASIG vencidas, ASIG sin
  // reserva, BO vencidos NO deben contarse en asig/bo (bug reportado por Mariano:
  // el alert Master mostraba reservado inflado porque STOCK_ASIG_APP incluia
  // todo state='ASIG' sin filtrar).
  describe('v976: filtro por lineReservesStock (expiraciones + asigReserva)', () => {
    const now = new Date('2026-09-17T12:00:00Z').getTime();
    const isoDaysAgo = (d) => new Date(now - d * 24 * 60 * 60 * 1000).toISOString();

    it('ASIG con asigAt >7d NO cuenta (v1380 vencida, antes v959 era 15d)', () => {
      const pedidos = [
        {
          clientCardCode: 'C1',
          closedAt: null,
          transferidoSAP: { via: 'service_layer_auto' },
          createdAt: isoDaysAgo(30),
          lines: [{ code: 'X', qtyOpen: 5, state: 'ASIG', asigAt: isoDaysAgo(20) }],
        },
      ];
      const r = aggregateForSku(pedidos, 'X', now);
      expect(r.asig).toBe(0);
      expect(r.asigByClient.get('C1')).toBeUndefined();
    });

    it('ASIG con asigAt <7d cuenta (fresco, v1380 alineado con src/pure)', () => {
      const pedidos = [
        {
          clientCardCode: 'C1',
          closedAt: null,
          transferidoSAP: { via: 'service_layer_auto' },
          lines: [{ code: 'X', qtyOpen: 5, state: 'ASIG', asigAt: isoDaysAgo(5) }],
        },
      ];
      const r = aggregateForSku(pedidos, 'X', now);
      expect(r.asig).toBe(5);
    });

    it('v1402 §40.10: ASIG con asigReserva=false AHORA cuenta (§40 estricto)', () => {
      const pedidos = [
        {
          clientCardCode: 'C1',
          closedAt: null,
          transferidoSAP: { via: 'service_layer_auto' },
          lines: [
            { code: 'X', qtyOpen: 5, state: 'ASIG', asigReserva: false, asigAt: isoDaysAgo(1) },
          ],
        },
      ];
      const r = aggregateForSku(pedidos, 'X', now);
      expect(r.asig).toBe(5);
    });

    it('el BO no vence: con más de 90 días sigue contando', () => {
      const pedidos = [
        {
          clientCardCode: 'C1',
          closedAt: null,
          transferidoSAP: { via: 'service_layer_auto' },
          createdAt: isoDaysAgo(95),
          lines: [{ code: 'X', qtyOpen: 8, state: 'BO' }],
        },
      ];
      expect(aggregateForSku(pedidos, 'X', now).bo).toBe(8);
      const uno = aggregateManySkus(pedidos, new Set(['X']), now).get('X');
      expect(uno.bo).toBe(8);
      expect(uno.boByClient.get('C1')).toBe(8);
    });

    it('v1388 §37: BO 30d SI cuenta (regla cambiada 2026-10-21, BO no vence a 7d)', () => {
      const pedidos = [
        {
          clientCardCode: 'C1',
          closedAt: null,
          transferidoSAP: { via: 'service_layer_auto' },
          createdAt: isoDaysAgo(30),
          lines: [{ code: 'X', qtyOpen: 8, state: 'BO' }],
        },
      ];
      const r = aggregateForSku(pedidos, 'X', now);
      expect(r.bo).toBe(8);
    });

    it('BO con pedido.createdAt <7d cuenta (v1380 alineado con src/pure)', () => {
      const pedidos = [
        {
          clientCardCode: 'C1',
          closedAt: null,
          transferidoSAP: { via: 'service_layer_auto' },
          createdAt: isoDaysAgo(5),
          lines: [{ code: 'X', qtyOpen: 8, state: 'BO' }],
        },
      ];
      const r = aggregateForSku(pedidos, 'X', now);
      expect(r.bo).toBe(8);
    });

    it('BO sin createdAt cuenta (backwards-compat)', () => {
      const pedidos = [
        {
          clientCardCode: 'C1',
          closedAt: null,
          transferidoSAP: { via: 'service_layer_auto' },
          lines: [{ code: 'X', qtyOpen: 8, state: 'BO' }],
        },
      ];
      const r = aggregateForSku(pedidos, 'X', now);
      expect(r.bo).toBe(8);
    });

    it('v1402 §40.10: caso mixto 3 pedidos ASIG (vencido + asigReserva=false + fresco) — cuentan los 2 vigentes', () => {
      const pedidos = [
        {
          clientCardCode: 'C1',
          closedAt: null,
          transferidoSAP: { via: 'service_layer_auto' },
          lines: [{ code: 'X', qtyOpen: 10, state: 'ASIG', asigAt: isoDaysAgo(20) }], // expirada TTL
        },
        {
          clientCardCode: 'C2',
          closedAt: null,
          transferidoSAP: { via: 'service_layer_auto' },
          lines: [
            { code: 'X', qtyOpen: 7, state: 'ASIG', asigReserva: false, asigAt: isoDaysAgo(3) },
          ],
        },
        {
          clientCardCode: 'C3',
          closedAt: null,
          transferidoSAP: { via: 'service_layer_auto' },
          lines: [{ code: 'X', qtyOpen: 4, state: 'ASIG', asigAt: isoDaysAgo(5) }],
        },
      ];
      const r = aggregateForSku(pedidos, 'X', now);
      // §40.10: C2 (asigReserva=false) AHORA cuenta. C1 (expirada TTL) sigue sin contar.
      expect(r.asig).toBe(11); // 7 (C2) + 4 (C3)
      expect(r.asigByClient.get('C1')).toBeUndefined();
      expect(r.asigByClient.get('C2')).toBe(7);
      expect(r.asigByClient.get('C3')).toBe(4);
    });
  });

  it('v578: pedido sin transferidoSAP se skippea (solo pedidos ya enviados a SAP cuentan)', () => {
    const pedidos = [
      // Sin transferidoSAP → NO cuenta (bug CARNADAS LOBERIA)
      { clientCardCode: 'C1', closedAt: null, lines: [{ code: 'X', qtyOpen: 10, state: 'BO' }] },
      {
        clientCardCode: 'C1',
        closedAt: null,
        transferidoSAP: null,
        lines: [{ code: 'X', qtyOpen: 20, state: 'BO' }],
      },
      // Con transferidoSAP → SI cuenta
      {
        clientCardCode: 'C2',
        closedAt: null,
        transferidoSAP: { via: 'service_layer_auto' },
        lines: [{ code: 'X', qtyOpen: 5, state: 'BO' }],
      },
      // via='app_only' (100% BO, no fue a SAP pero fue procesado) → SI cuenta
      {
        clientCardCode: 'C3',
        closedAt: null,
        transferidoSAP: { via: 'app_only', reason: 'all_lines_bo' },
        lines: [{ code: 'X', qtyOpen: 3, state: 'BO' }],
      },
    ];
    const r = aggregateForSku(pedidos, 'X');
    expect(r.bo).toBe(8); // 5 + 3, NO los 10 ni 20 sin transferidoSAP
    expect(r.boByClient.get('C1')).toBeUndefined();
    expect(r.boByClient.get('C2')).toBe(5);
    expect(r.boByClient.get('C3')).toBe(3);
  });
});

describe('readSyncMode', () => {
  it('default shadow si no existe state', async () => {
    const deps = { fbDb: makeFakeFbDb(), log: vi.fn() };
    expect(await readSyncMode(deps)).toBe('shadow');
  });
  it('lee active si mode=active', async () => {
    const deps = { fbDb: makeFakeFbDb({ syncState: { mode: 'active' } }), log: vi.fn() };
    expect(await readSyncMode(deps)).toBe('active');
  });
  it('fallback shadow para valores desconocidos', async () => {
    const deps = { fbDb: makeFakeFbDb({ syncState: { mode: 'foo' } }), log: vi.fn() };
    expect(await readSyncMode(deps)).toBe('shadow');
  });
});

describe('recalcSnapshotForSkus — shadow', () => {
  it('escribe a stock_snapshot_shadow_v3 (no toca stock_snapshot)', async () => {
    const fbDb = makeFakeFbDb({
      pedidos: [
        {
          id: 'P1',
          data: {
            clientCardCode: 'C001',
            closedAt: null,
            transferidoSAP: { via: 'service_layer_auto' },
            lines: [{ code: 'SKU-X', qtyOpen: 5, state: 'BO' }],
          },
        },
      ],
    });
    const deps = { fbDb, log: vi.fn() };
    const skus = new Set(['SKU-X']);
    const r = await recalcSnapshotForSkus(deps, skus);
    expect(r.mode).toBe('shadow');
    expect(r.snapshotDoc).toBe('app_config/stock_snapshot_shadow_v3');
    expect(r.totals['SKU-X']).toEqual({ bo: 5, asig: 0 });
    // NADIE escribio a stock_snapshot
    expect(fbDb._writes.every((w) => w.path === 'app_config/stock_snapshot_shadow_v3')).toBe(true);
  });

  it('active mode escribe a stock_snapshot_app (doc separado)', async () => {
    const fbDb = makeFakeFbDb({
      syncState: { mode: 'active' },
      pedidos: [
        {
          id: 'P1',
          data: {
            clientCardCode: 'C001',
            closedAt: null,
            transferidoSAP: { via: 'service_layer_auto' },
            lines: [{ code: 'X', qtyOpen: 3, state: 'ASIG' }],
          },
        },
      ],
    });
    const deps = { fbDb, log: vi.fn() };
    const r = await recalcSnapshotForSkus(deps, new Set(['X']));
    expect(r.mode).toBe('active');
    expect(r.snapshotDoc).toBe('app_config/stock_snapshot_app');
    // v554+ (bugfix): usamos update() con dotted paths para evitar que
    // set({field:{}},merge) pise el mapa entero cuando esta vacio. Los tests
    // asertan sobre las keys dotted que llegan al update.
    // Hay 2 writes: (1) set base sourceApp+updatedAtApp, (2) update dotted paths.
    const writes = fbDb._writes;
    expect(writes.length).toBeGreaterThanOrEqual(2);
    const updateWrite = writes.find((w) => w.type === 'update');
    expect(updateWrite).toBeTruthy();
    expect(updateWrite.data['asigBySkuApp.X']).toBe(3);
    expect(updateWrite.data['backorderBySkuApp.X']).toBe(0);
    expect(updateWrite.data['asigByClientSkuApp.C001::X']).toBe(3);
    // NO tocar key SAP-source (backorderBySku). Ni set ni update la mencionan.
    const setWrite = writes.find((w) => w.type === 'set');
    expect(setWrite.data.backorderBySku).toBeUndefined();
    expect(updateWrite.data.backorderBySku).toBeUndefined();
  });

  it('v567: active mode escribe backorderByClientSkuApp[cc::sku] para state=BO', async () => {
    const fbDb = makeFakeFbDb({
      syncState: { mode: 'active' },
      pedidos: [
        {
          id: 'P1',
          data: {
            clientCardCode: 'C30718204905',
            closedAt: null,
            transferidoSAP: { via: 'service_layer_auto' },
            lines: [{ code: 'SN2500HGFG', qtyOpen: 4, state: 'BO' }],
          },
        },
      ],
    });
    const deps = { fbDb, log: vi.fn() };
    await recalcSnapshotForSkus(deps, new Set(['SN2500HGFG']));
    const updateWrite = fbDb._writes.find((w) => w.type === 'update');
    expect(updateWrite.data['backorderBySkuApp.SN2500HGFG']).toBe(4);
    expect(updateWrite.data['backorderByClientSkuApp.C30718204905::SN2500HGFG']).toBe(4);
    // El sku esta en BO, no en ASIG → asig por cliente NO se toca
    expect(updateWrite.data['asigByClientSkuApp.C30718204905::SN2500HGFG']).toBeUndefined();
  });

  it('sin SKUs afectados: no escribe nada', async () => {
    const fbDb = makeFakeFbDb();
    const deps = { fbDb, log: vi.fn() };
    const r = await recalcSnapshotForSkus(deps, new Set());
    expect(r.skusRecalculated).toBe(0);
    expect(fbDb._writes.length).toBe(0);
  });

  it('agrega multiples SKUs en un solo write', async () => {
    const fbDb = makeFakeFbDb({
      pedidos: [
        {
          id: 'P1',
          data: {
            clientCardCode: 'C1',
            closedAt: null,
            transferidoSAP: { via: 'service_layer_auto' },
            lines: [
              { code: 'A', qtyOpen: 2, state: 'BO' },
              { code: 'B', qtyOpen: 3, state: 'ASIG' },
            ],
          },
        },
      ],
    });
    const deps = { fbDb, log: vi.fn() };
    await recalcSnapshotForSkus(deps, new Set(['A', 'B']));
    // v554+ (bugfix): 2 writes ahora (set base + update dotted). Ambos SKUs
    // en el mismo update batch.
    expect(fbDb._writes).toHaveLength(2);
    const updateWrite = fbDb._writes.find((w) => w.type === 'update');
    expect(updateWrite.data['backorderBySkuApp.A']).toBe(2);
    expect(updateWrite.data['asigBySkuApp.B']).toBe(3);
  });
});

describe('recalcularVigentes', () => {
  it('baja a cero una reserva que venció sin que nadie guarde el pedido', async () => {
    const haceDias = (d) => new Date(Date.now() - d * 24 * 60 * 60 * 1000).toISOString();
    const linea = (code, dias) => ({ code, qtyOpen: 3, state: 'ASIG', asigAt: haceDias(dias) });
    const data = {
      clientCardCode: 'C001',
      closedAt: null,
      transferidoSAP: { via: 'service_layer_auto' },
      lines: [linea('VENCIDA', 8), linea('VIGENTE', 2)],
    };
    const fbDb = makeFakeFbDb({
      syncState: { mode: 'active' },
      pedidos: [{ id: 'P1', data }],
    });
    fbDb._store.snapshots['app_config/stock_snapshot_app'] = {
      asigBySkuApp: { VENCIDA: 3, VIGENTE: 3, SIN_RESERVA: 0, 'RARO/1': 2 },
    };
    const r = await recalcularVigentes({ fbDb, log: vi.fn() });
    expect(r.skusRecalculated).toBe(2);
    const { data: escrito } = fbDb._writes.find((w) => w.type === 'update');
    expect(escrito['asigBySkuApp.VENCIDA']).toBe(0);
    expect(escrito['asigBySkuApp.VIGENTE']).toBe(3);
  });

  it('recupera un BO abierto que el resumen tenía en cero, con una sola lectura', async () => {
    const data = {
      clientCardCode: 'C001',
      closedAt: null,
      createdAt: '2020-01-01T00:00:00Z',
      transferidoSAP: { via: 'service_layer_auto' },
      lines: [
        { code: 'VIEJO', qtyOpen: 3, state: 'BO' },
        { code: 'RARO/1', qtyOpen: 3, state: 'BO' },
      ],
    };
    const fbDb = makeFakeFbDb({ syncState: { mode: 'active' }, pedidos: [{ id: 'P1', data }] });
    fbDb._store.snapshots['app_config/stock_snapshot_app'] = { backorderBySkuApp: { VIEJO: 0 } };
    const coleccion = vi.spyOn(fbDb, 'collection');
    const r = await recalcularVigentes({ fbDb, log: vi.fn() });
    expect(r.totals).toEqual({ VIEJO: { bo: 3, asig: 0 } });
    expect(coleccion.mock.calls.filter(([c]) => c === 'pedidos')).toHaveLength(1);
  });
});

describe('lineReservesStock — v1269 asigReserva en confirmed', () => {
  const now = new Date('2026-10-14T12:00:00Z').getTime();
  const isoDaysAgo = (d) => new Date(now - d * 24 * 60 * 60 * 1000).toISOString();

  it('confirmed con asigReserva=false (toggle admin) -> no reserva', () => {
    const line = { state: 'confirmed', qtyOpen: 2, asigReserva: false };
    const pedido = { confirmedAt: isoDaysAgo(3) };
    expect(lineReservesStock(line, now, pedido)).toBe(false);
  });

  it('confirmed con asigReserva=0 (entero SAP) -> no reserva', () => {
    const line = { state: 'confirmed', qtyOpen: 2, asigReserva: 0 };
    const pedido = { confirmedAt: isoDaysAgo(3) };
    expect(lineReservesStock(line, now, pedido)).toBe(false);
  });

  it('confirmed con asigReserva=undefined (default pre-v1269) -> si reserva', () => {
    const line = { state: 'confirmed', qtyOpen: 2 };
    const pedido = { confirmedAt: isoDaysAgo(3) };
    expect(lineReservesStock(line, now, pedido)).toBe(true);
  });

  it('confirmed con asigReserva=true (explicito) -> si reserva', () => {
    const line = { state: 'confirmed', qtyOpen: 2, asigReserva: true };
    const pedido = { confirmedAt: isoDaysAgo(3) };
    expect(lineReservesStock(line, now, pedido)).toBe(true);
  });
});
