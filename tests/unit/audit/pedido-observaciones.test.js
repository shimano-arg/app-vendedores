// @ts-check
/**
 * Regresion del campo informativo de observaciones en el flujo de pedidos.
 * El contrato ya existente del commit CF lo persiste en Firestore; este test
 * protege la captura/render del Legacy y que la integracion SAP no lo use.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '../../..');
const INDEX_HTML = readFileSync(resolve(ROOT, 'index.html'), 'utf8');
const MODAL_SOURCE = readFileSync(resolve(ROOT, 'src/domains/pedidos-modal.js'), 'utf8');
const SAP_SOURCE = readFileSync(resolve(ROOT, 'src/domains/sap-service-layer.js'), 'utf8');

describe('pedido observations — Legacy', () => {
  it('expone el campo debajo de forma de entrega y lo limpia al abrir el review', () => {
    const deliveryEnd = INDEX_HTML.indexOf('<div id="rv-discount"></div>');
    const observationField = INDEX_HTML.indexOf('id="rv-observaciones"');
    expect(observationField).toBeGreaterThan(-1);
    expect(observationField).toBeLessThan(deliveryEnd);
    expect(INDEX_HTML).toMatch(/id="rv-observaciones"[^>]*maxlength="1000"/);
    expect(MODAL_SOURCE).toContain("'rv-observaciones'");
  });

  it('captura y proyecta la observacion sin cambiar el payload de SAP', () => {
    expect(INDEX_HTML).toContain(
      "const observaciones = String((document.getElementById('rv-observaciones') || {}).value || '').trim().slice(0, 1000);"
    );
    expect(INDEX_HTML).toMatch(/formaEntrega:\s*\{[\s\S]*?\},\r?\n\s*observaciones,/);
    expect(INDEX_HTML).toContain('observaciones: d.observaciones ||');
    expect(INDEX_HTML).toContain('observaciones: p.observaciones ||');
    expect(SAP_SOURCE).not.toContain('observaciones');
  });

  it('escapa y muestra comentarios debajo del estado SAP solo cuando existen', () => {
    const statusPos = INDEX_HTML.indexOf('// Estado SAP');
    const observationPos = INDEX_HTML.indexOf('const _observaciones = String(c.observaciones ||');
    expect(statusPos).toBeGreaterThan(-1);
    expect(observationPos).toBeGreaterThan(statusPos);
    expect(INDEX_HTML).toContain('escapeHtml(_observaciones)');
  });
});
