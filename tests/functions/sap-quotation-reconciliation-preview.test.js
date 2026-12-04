import { describe, expect, it } from 'vitest';
import { buildSapQuotationReconciliationPreview } from '../../functions/core/sap-quotation-reconciliation-preview-core.js';
import fixture from '../fixtures/sap-quotation-840.json';

describe('buildSapQuotationReconciliationPreview', () => {
  it('reconcilia #840 por DocEntry y marca Facturado en dry-run', () => {
    const preview = buildSapQuotationReconciliationPreview(fixture);
    expect(preview.dryRun).toBe(true);
    expect(preview.chain).toMatchObject({
      quotationDocEntry: 2000690,
      orderDocEntry: 21296,
      invoiceDocEntries: [20430],
    });
    expect(preview.lines[0]).toMatchObject({
      sku: 'SKU-840',
      invoiceQty: 16,
      before: { qtyInvoiced: 0, qtyOpen: 16 },
      after: { qtyInvoiced: 16, qtyOpen: 0 },
    });
    expect(preview.after).toMatchObject({
      plannerStatus: 'Facturado',
      manualClosureRemoved: true,
      historyPreserved: true,
    });
  });

  it('ignora factura anulada y duplicados sin completar unidades', () => {
    const input = structuredClone(fixture);
    input.pedido.lines[0].qty = 20;
    input.invoices.push(structuredClone(input.invoices[0]), {
      DocEntry: 20431,
      DocNum: '00003-00043909',
      Cancelled: 'tYES',
      DocumentLines: input.invoices[0].DocumentLines,
    });
    const preview = buildSapQuotationReconciliationPreview(input);
    expect(preview.chain.invoiceDocEntries).toEqual([20430]);
    expect(preview.chain.cancelledInvoiceDocEntries).toEqual([20431]);
    expect(preview.verification.duplicateInvoicesIgnored).toBe(2);
    expect(preview.after.plannerStatus).toBe('Pendiente de facturar');
    expect(preview.lines[0].after.qtyOpen).toBe(4);
  });

  it('rechaza cruzar documentos por DocNum o por una línea sin lineage', () => {
    const input = structuredClone(fixture);
    input.order.DocumentLines[0].BaseEntry = 999;
    expect(() => buildSapQuotationReconciliationPreview(input)).toThrow(
      'BaseType=23/BaseEntry/BaseLine'
    );
  });
});
