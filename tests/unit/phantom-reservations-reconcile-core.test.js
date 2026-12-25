// @ts-check
import { describe, expect, it } from 'vitest';
import {
  aggregateLiveReservations,
  aggregateLiveReservationsByClient,
  buildDryRunReport,
  buildReservationLineRows,
  classifyReservationLine,
  extractReservationAggregates,
  reconcilePerSkuAssignments,
  reconcileReservationAggregates,
} from '../../functions/core/phantom-reservations-reconcile-core.js';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const recent = new Date(NOW - 2 * 24 * 60 * 60 * 1000).toISOString();

const reserve = (line, _now, pedido) => {
  if (line.state === 'ASIG') return Boolean(line.asigAt) && !pedido.closedAt;
  return Boolean(pedido.confirmedAt) && !pedido.transferidoSAP?.orderDocEntry && !pedido.closedAt;
};

function makePedido(overrides = {}) {
  return {
    _fsId: 'p-1',
    orderNumber: 1105,
    clientName: 'Cliente de prueba',
    clientCardCode: 'C-1',
    confirmedAt: recent,
    closedAt: null,
    lines: [{ code: 'SN2500FG', state: 'confirmed', qty: 2, qtyOpen: 2 }],
    ...overrides,
  };
}

describe('phantom reservations reconciliation core', () => {
  it('counts confirmed without SO as a live app reservation on dep 11', () => {
    const rows = buildReservationLineRows({
      pedidos: [makePedido()],
      nowMs: NOW,
      lineReservesStock: reserve,
    });
    expect(rows[0]).toMatchObject({ sku: 'SN2500FG', deposito: 11, appReservation: true });
    expect(aggregateLiveReservations(rows)).toEqual({
      SN2500FG: { confirmed: 2, asig: 0, total: 2 },
    });
  });

  it('keeps an active ASIG reservation valid without requiring SAP evidence', () => {
    const row = buildReservationLineRows({
      pedidos: [
        makePedido({
          lines: [{ code: 'SN2500FG', state: 'ASIG', qtyOpen: 2, asigAt: recent }],
        }),
      ],
      nowMs: NOW,
      lineReservesStock: reserve,
    })[0];
    expect(classifyReservationLine(row, null)).toMatchObject({
      classification: 'valida_asig_app',
      unidadesRespaldadas: 2,
    });
  });

  it('keeps a stale per-client Stock Asignado key out of release without SAP evidence', () => {
    const rows = buildReservationLineRows({
      pedidos: [
        makePedido({ lines: [{ code: 'SN2500FG', state: 'ASIG', qtyOpen: 2, asigAt: recent }] }),
      ],
      nowMs: NOW,
      lineReservesStock: reserve,
    });
    const liveByClient = aggregateLiveReservationsByClient(rows);
    const noEvidence = reconcilePerSkuAssignments({
      perSkuSnapshots: { SN2500FG: { asignadas: { byClient: { 'C-OLD': 2 } } } },
      liveByClient,
      sapEvidenceComplete: false,
    });
    expect(noEvidence).toContainEqual(
      expect.objectContaining({
        sku: 'SN2500FG',
        cardCode: 'C-OLD',
        excedente: 2,
        classification: 'sin_evidencia',
      })
    );
    const withEvidence = reconcilePerSkuAssignments({
      perSkuSnapshots: { SN2500FG: { asignadas: { byClient: { 'C-OLD': 2 } } } },
      liveByClient,
      sapEvidenceComplete: true,
      snapshotComplete: true,
    });
    expect(withEvidence[0]).toMatchObject({ classification: 'candidato_fantasma', excedente: 2 });
    expect(
      reconcilePerSkuAssignments({
        perSkuSnapshots: { SN2500FG: { asignadas: { byClient: { 'C-OLD': 2 } } } },
        liveByClient,
        sapEvidenceComplete: true,
        snapshotComplete: false,
      })[0]
    ).toMatchObject({ classification: 'sin_evidencia' });
  });

  it('does not count BO, transit, closed or SO-linked lines as dep-11 app reserves', () => {
    const pedidos = [
      makePedido({ _fsId: 'bo', lines: [{ code: 'A', state: 'BO', qtyOpen: 3 }] }),
      makePedido({
        _fsId: 'tr',
        lines: [{ code: 'B', state: 'ASIG', qtyOpen: 2, asigAt: recent, enTransito: true }],
      }),
      makePedido({
        _fsId: 'so',
        transferidoSAP: { orderDocEntry: 9 },
        lines: [{ code: 'C', state: 'confirmed', qtyOpen: 2 }],
      }),
      makePedido({
        _fsId: 'closed',
        closedAt: recent,
        lines: [{ code: 'D', state: 'confirmed', qtyOpen: 2 }],
      }),
    ];
    const rows = buildReservationLineRows({ pedidos, nowMs: NOW, lineReservesStock: reserve });
    const live = aggregateLiveReservations(rows);
    expect(live).toEqual({});
    expect(rows.find((r) => r.sku === 'B')).toMatchObject({ deposito: 12, appReservation: false });
  });

  it('marks a snapshot aggregate without a live line as a candidate only with complete SAP evidence', () => {
    const aggregates = extractReservationAggregates({
      stockSnapshot: { confirmadasBySku: JSON.stringify({ SN2500FG: 2 }) },
      stockSnapshotApp: { asigBySkuApp: { SN2500FG: 0 } },
    });
    const live = {};
    expect(
      reconcileReservationAggregates({ live, aggregates, sapEvidenceComplete: true })
    ).toMatchObject([
      { sku: 'SN2500FG', excedenteConfirmed: 2, classification: 'candidato_fantasma' },
    ]);
    expect(
      reconcileReservationAggregates({ live, aggregates, sapEvidenceComplete: false })
    ).toMatchObject([{ sku: 'SN2500FG', classification: 'sin_evidencia' }]);
  });

  it('classifies linked SO, partial invoice, closed quotation and incomplete evidence', () => {
    const row = buildReservationLineRows({
      pedidos: [makePedido()],
      nowMs: NOW,
      lineReservesStock: reserve,
    })[0];
    const base = { queryStatus: 'complete', quotation: { DocEntry: 10 }, invoices: [] };
    expect(classifyReservationLine(row, { ...base, order: { DocEntry: 20 } })).toMatchObject({
      classification: 'valida_orden_sap',
      estadoSap: 'orden vinculada; factura pendiente',
    });
    expect(
      classifyReservationLine(row, {
        ...base,
        order: { DocEntry: 20 },
        invoices: [{ DocEntry: 30, DocumentLines: [{ BaseType: 17, BaseEntry: 20, Quantity: 1 }] }],
      })
    ).toMatchObject({ classification: 'facturado_parcial', unidadesRespaldadas: 1 });
    expect(
      classifyReservationLine(row, {
        ...base,
        quotation: { DocEntry: 10, DocumentStatus: 'bost_Close', Cancelled: 'tNO' },
        order: null,
      })
    ).toMatchObject({ classification: 'candidato_fantasma', excedenteConfirmado: 2 });
    expect(
      classifyReservationLine(row, { queryStatus: 'incomplete', error: 'SAP timeout' })
    ).toMatchObject({
      classification: 'sin_evidencia',
    });
  });

  it('keeps partial and no-evidence rows out of the release candidates section', () => {
    const row = buildReservationLineRows({
      pedidos: [makePedido()],
      nowMs: NOW,
      lineReservesStock: reserve,
    })[0];
    const report = buildDryRunReport({
      lineRows: [row],
      evidenceByLine: {
        [row.lineId]: { queryStatus: 'incomplete', error: 'not available', invoices: [] },
      },
      aggregateRows: [],
    });
    expect(report.dryRun).toBe(true);
    expect(report.sections.candidatosLiberar).toHaveLength(0);
    expect(report.sections.sinEvidencia).toHaveLength(1);
  });
});
