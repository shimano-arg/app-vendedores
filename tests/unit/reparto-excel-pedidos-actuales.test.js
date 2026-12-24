// @ts-check
// El Excel de Reparto (export e import) usa los mismos clientes que la pantalla:
// los pedidos actuales, no la lista guardada al ingresar la mercadería.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  consolidateClientesBO,
  distributeRepartoCliente,
} from '../../src/pure/reparto-consolidate.js';
import { computeRepartoExcelExportRows } from '../../src/pure/reparto-excel-export-rows.js';
import {
  groupImportMatchesByReparto,
  validateRepartoExcelImport,
} from '../../src/pure/reparto-excel-import-validator.js';
import { buildVirtualRepartoCards } from '../../src/pure/reparto-virtual.js';

const html = readFileSync(resolve(__dirname, '../../index.html'), 'utf8').replace(/\r\n/g, '\n');
const fn = (nombre) => {
  const i = html.search(new RegExp(`^(async )?function ${nombre}\\(`, 'm'));
  if (i < 0) throw new Error(`falta ${nombre} en index.html`);
  return html.slice(i, html.indexOf('\n}', i) + 2);
};
const pedido = (id, cc, lines, extra = {}) => ({
  _fsId: id,
  clientCardCode: cc,
  clientName: `Cliente ${cc}`,
  createdAt: `2026-01-0${id.slice(1)}T10:00:00Z`,
  lines: lines.map(([code, qtyOpen, state = 'BO']) => ({ code, qtyOpen, qty: qtyOpen, state })),
  ...extra,
});

/** @type {any} */
let ctx;
beforeEach(() => {
  ctx = {
    console,
    globalPedidos: [
      pedido('p1', 'C1', [['SKU-A', 3]]),
      pedido('p2', 'C1', [['SKU-A', 2]]),
      pedido('p3', 'C2', [
        ['SKU-A', 4],
        ['SKU-B', 6],
      ]),
      pedido('p4', 'C9', [['SKU-A', 7, 'cancelled']]),
    ],
    _repartoIngresos: [
      // Lista guardada vieja: C9 ya canceló y faltan C1 y C2.
      {
        _id: 'ING1',
        sku: 'SKU-A',
        status: 'pending',
        clientesBO: [{ pedidoId: 'p4', lineIndex: 0, clientCardCode: 'C9', qtyBackorder: 7 }],
      },
    ],
    _repartoIndiceBO: null,
    _pedidosSnapshotLoaded: true,
    _repartoFiltrarVigentes: () => {},
    _repartoEsTransito: () => false,
    getStockDisponibleVenta: (sku) => ({ 'SKU-A': 8, 'SKU-B': 5 })[sku] || 0,
    __phase0: {
      pure: {
        repartoVirtual: { buildVirtualRepartoCards },
        repartoConsolidate: { consolidateClientesBO, distributeRepartoCliente },
      },
    },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of [
    '_repartoStockFisico',
    '_repartoLiveClientesBO',
    '_repartoIndexarBO',
    '_repartoClientesActuales',
    '_repartoCardsVigentes',
    '_repartoIngresosParaExcel',
  ])
    vm.runInContext(fn(f), ctx);
});

const filas = () =>
  computeRepartoExcelExportRows(
    ctx._repartoIngresosParaExcel(),
    { hideNoStock: true },
    {
      getStockFisico: (_s, ing) => ctx._repartoStockFisico(ing),
      consolidateFn: consolidateClientesBO,
    }
  ).rows;

describe('Excel de Reparto con los pedidos actuales', () => {
  it('exporta a quienes esperan hoy, no la lista guardada', () => {
    expect(filas().map((r) => [r.Codigo, r.CardCode, r.Backorder, r.RepartoId])).toEqual([
      ['SKU-A', 'C1', 5, 'ING1'],
      ['SKU-A', 'C2', 4, 'ING1'],
      ['SKU-B', 'C2', 6, 'virtual-SKU-B'],
    ]);
  });

  it('no arma el Excel si los pedidos todavía no cargaron', () => {
    ctx._pedidosSnapshotLoaded = false;
    expect(ctx._repartoIngresosParaExcel()).toBeNull();
  });

  it('lo exportado se puede volver a importar, también sin ingreso guardado', () => {
    const rows = filas().map((r, i) => ({ ...r, __rowIndex: i + 2, Asignado: 4 }));
    const activos = ctx._repartoIngresosParaExcel().map((i) => ({
      ...i,
      stockDisponible: ctx._repartoStockFisico(i),
      clientesBO: consolidateClientesBO(i.clientesBO),
    }));
    const r = validateRepartoExcelImport(rows, activos);
    expect(r.errores).toEqual([]);
    expect(groupImportMatchesByReparto(r.conCambios).map((g) => g.repartoId)).toEqual([
      'ING1',
      'virtual-SKU-B',
    ]);
  });
});

describe('importar un Excel con clientes que ya no esperan', () => {
  const activo = [
    { _id: 'ING1', sku: 'SKU-A', status: 'pending', stockDisponible: 5, clientesBO: [] },
  ];
  const fila = { RepartoId: 'ING1', CardCode: 'C9', Codigo: 'SKU-A' };
  it('sin cantidades no bloquea el archivo', () => {
    expect(
      validateRepartoExcelImport([{ ...fila, Asignado: 0, Eliminar: 0 }], activo).errores
    ).toEqual([]);
  });
  it('con cantidades sigue siendo un error', () => {
    const r = validateRepartoExcelImport([{ ...fila, Asignado: 1, Eliminar: 0 }], activo);
    expect(r.errores.map((e) => e.type)).toEqual(['not_found']);
  });
});

describe('aplicar lo importado', () => {
  const src = readFileSync(resolve(__dirname, '../../src/domains/exports-reparto.js'), 'utf8');
  it('no lee la lista guardada en ningún paso', () => {
    expect(src).not.toContain('w._repartoIngresos)');
    expect(src).toContain('w._repartoEnviar(');
  });

  const enviar = async (ing) => {
    const update = vi.fn(async () => {});
    const callable = vi.fn(async () => ({ data: { ok: true } }));
    Object.assign(ctx, {
      _repartoCerrarOcultos: vi.fn(async () => {}),
      fbDb: { collection: () => ({ doc: () => ({ update }) }) },
      firebase: { app: () => ({ functions: () => ({ httpsCallable: () => callable }) }) },
    });
    vm.runInContext(fn('_repartoEnviar'), ctx);
    const a = [{ pedidoId: 'p3', lineIndex: 1, qtyAsignada: 2 }];
    expect(await ctx._repartoEnviar(ing, a, [])).toEqual({ ok: true });
    return { update, payload: /** @type {any} */ (callable.mock.calls[0])[0] };
  };
  it('con ingreso guardado actualiza la lista antes de enviar', async () => {
    const { update, payload } = await enviar({ _id: 'ING1', sku: 'SKU-A' });
    const doc = /** @type {any} */ (update.mock.calls[0])[0];
    expect(doc.clientesBO.map((c) => c.pedidoId)).toEqual(['p1', 'p2', 'p3']);
    expect(payload.ingresoId).toBe('ING1');
  });
  it('sin ingreso guardado lo pide como virtual', async () => {
    const { update, payload } = await enviar({
      _id: 'virtual-SKU-B',
      sku: 'SKU-B',
      _virtual: true,
    });
    expect(update).not.toHaveBeenCalled();
    expect(payload).toMatchObject({ virtual: true, sku: 'SKU-B' });
    expect(payload.clientesBO).toHaveLength(1);
  });
});
