#!/usr/bin/env node
/**
 * Vista previa dirigida de una cadena SAP Oferta -> Orden -> Factura.
 *
 * Es read-only por diseño: lee un JSON exportado/fixture y nunca inicializa
 * Firebase, nunca llama al Service Layer y rechaza --apply. Para #840:
 *   node scripts/preview-sap-quotation-reconciliation.mjs \
 *     --fixture tests/fixtures/sap-quotation-840.json
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildSapQuotationReconciliationPreview } from '../functions/core/sap-quotation-reconciliation-preview-core.js';

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--apply')) {
    console.error('ERROR: esta herramienta es solo dry-run; no existe modo apply.');
    process.exitCode = 2;
    return;
  }
  const fixtureIndex = args.indexOf('--fixture');
  const fixturePath = fixtureIndex >= 0 ? args[fixtureIndex + 1] : null;
  if (!fixturePath || fixturePath.startsWith('--')) {
    console.error('Uso: node scripts/preview-sap-quotation-reconciliation.mjs --fixture <json>');
    process.exitCode = 2;
    return;
  }
  const input = JSON.parse(readFileSync(resolve(fixturePath), 'utf8'));
  const preview = buildSapQuotationReconciliationPreview(input);
  console.log(JSON.stringify(preview, null, 2));
}

main();
