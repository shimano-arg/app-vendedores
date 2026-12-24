// @ts-check
// El resumen lo escriben dos procesos: la función (mes en curso) y la corrida
// de BigQuery (todo el año). Tienen que agrupar igual.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sqlLineasDelMes, sqlNotasDelMes } from '../../functions/core/resumen-ventas-core.js';

const py = readFileSync(
  new URL('../../scripts/sync_sap_to_bigquery.py', import.meta.url),
  'utf8'
).replace(/\r\n/g, '\n');
const fn = py.slice(
  py.indexOf('def sync_dashboard_snapshot_to_firestore'),
  py.indexOf('def sync_backorder_dashboard_tables')
);
const plano = (/** @type {string} */ s) => s.replace(/\s+/g, ' ');
const MES = { anio: 2026, mes: 12 };

describe('resumen de ventas: función y corrida', () => {
  it('usan las mismas familias', () => {
    for (const s of [
      "WHEN UPPER(familia) = 'REEL' THEN 'REEL'",
      "WHEN UPPER(familia) = 'CAÑAS' THEN 'CANAS'",
    ]) {
      expect(plano(fn)).toContain(s);
      expect(plano(sqlLineasDelMes(MES))).toContain(s);
    }
  });
  it('usan las mismas vistas y descartan los anulados', () => {
    for (const s of ['shimano_app.v_facturas_sap`', "COALESCE(cancelled, 'tNO') = 'tNO'"]) {
      expect(fn).toContain(s);
      expect(sqlNotasDelMes(MES)).toContain(s);
    }
    expect(fn).toContain('shimano_app.v_ventas_lineas`');
    expect(sqlLineasDelMes(MES)).toContain('shimano_app.v_ventas_lineas`');
  });
  it('la corrida pone en cero los meses cerrados que quedaron sin ventas', () => {
    expect(fn).toContain('_resumenes_sin_ventas(');
  });
});
