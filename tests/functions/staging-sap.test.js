// @ts-check
// Etapa 2 de la normalización de BigQuery: líneas de los documentos de SAP.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  DOCUMENTOS,
  MAX_DOCS,
  refrescarStagingSap,
  sqlDiferencias,
  sqlModificadas,
  sqlRearmar,
  sqlReemplazar,
  unirResultados,
} from '../../functions/core/staging-sap-core.js';

const [FACTURAS, NOTAS] = DOCUMENTOS;
// 15:10 en Argentina (UTC-3).
const TARDE = Date.parse('2026-12-28T18:10:00Z');
const A23 = Date.parse('2026-12-29T02:01:00Z');
const hace = (/** @type {number} */ min, desde = TARDE) =>
  new Date(desde - min * 60000).toISOString();

/** @param {{modificada?: string, revisada?: string, dif?: any, nowMs?: number, documentos?: any[]}} [o] */
function armar({ modificada = '1', revisada, dif = { n: 0 }, nowMs = TARDE, documentos } = {}) {
  const docs = documentos || [FACTURAS];
  const consultas = /** @type {string[]} */ ([]);
  const guardarEstado = vi.fn(async () => {});
  const deps = {
    consultar: vi.fn(async (/** @type {string} */ sql) => {
      consultas.push(sql);
      if (sql === sqlModificadas(docs)) return docs.map((d) => ({ table_id: d.cruda, ms: 2 }));
      if (sql.startsWith('SELECT COUNT(*) AS n')) return [dif];
      return [];
    }),
    leerEstado: async () =>
      Object.fromEntries(
        docs.map((d) => [d.cruda, { modificada, revisada: revisada || hace(5, nowMs) }])
      ),
    guardarEstado,
    flags: /** @type {Record<string, unknown>} */ ({}),
    nowMs,
    documentos: docs,
  };
  return { deps, consultas, guardarEstado };
}

describe('refrescarStagingSap', () => {
  it('si la tabla cruda no cambió, no lee datos ni guarda nada', async () => {
    const { deps, consultas, guardarEstado } = armar({ modificada: '2' });
    expect(await refrescarStagingSap(deps)).toEqual({ ok: true, detalle: 'SAP sin cambios' });
    expect(consultas).toEqual([sqlModificadas([FACTURAS])]);
    expect(guardarEstado).not.toHaveBeenCalled();
  });

  it('si cambió y no hay documentos distintos, no escribe la tabla', async () => {
    const { deps, consultas, guardarEstado } = armar();
    expect((await refrescarStagingSap(deps)).detalle).toBe('facturas: sin diferencias');
    expect(consultas).toEqual([sqlModificadas([FACTURAS]), sqlDiferencias(FACTURAS)]);
    expect(guardarEstado).toHaveBeenCalledWith({
      sap_invoices_raw: { modificada: '2', revisada: hace(0) },
    });
  });

  it('reemplaza solo los documentos distintos', async () => {
    const dif = { n: 2, ids: ['7', '8'], desde: '2026-12-01', hasta: '2026-12-24', sin_fecha: 0 };
    const { deps, consultas } = armar({ dif });
    expect((await refrescarStagingSap(deps)).detalle).toBe('facturas: 2 documentos');
    expect(consultas.at(-1)).toBe(
      sqlReemplazar(FACTURAS, { ids: [7, 8], desde: '2026-12-01', hasta: '2026-12-24' })
    );
  });

  it('con demasiados documentos distintos rearma la tabla', async () => {
    const { deps, consultas } = armar({ dif: { n: MAX_DOCS + 1, ids: [1] } });
    await refrescarStagingSap(deps);
    expect(consultas.at(-1)).toBe(sqlRearmar(FACTURAS));
  });

  it('sin estado previo rearma la tabla', async () => {
    const { deps, consultas } = armar();
    deps.leerEstado = async () => /** @type {any} */ (undefined);
    await refrescarStagingSap(deps);
    expect(consultas).toEqual([sqlModificadas([FACTURAS]), sqlRearmar(FACTURAS)]);
  });

  it('a las 23 compara una sola vez aunque no haya cambios', async () => {
    const primera = armar({ modificada: '2', nowMs: A23 });
    // La revisión anterior fue por la tarde.
    primera.deps.leerEstado = async () => ({
      sap_invoices_raw: { modificada: '2', revisada: hace(300, A23) },
    });
    await refrescarStagingSap(primera.deps);
    expect(primera.consultas.at(-1)).toBe(sqlDiferencias(FACTURAS));

    const segunda = armar({ modificada: '2', nowMs: A23 + 5 * 60000, revisada: hace(0, A23) });
    await refrescarStagingSap(segunda.deps);
    expect(segunda.consultas).toHaveLength(1);
  });

  it('si una tabla falla, avisa, no guarda su estado y las otras siguen', async () => {
    const { deps, guardarEstado } = armar({ documentos: [FACTURAS, NOTAS] });
    const original = deps.consultar.getMockImplementation();
    deps.consultar.mockImplementation(async (sql) => {
      if (sql === sqlDiferencias(FACTURAS)) throw new Error('falló');
      return /** @type {any} */ (original)(sql);
    });
    const r = await refrescarStagingSap(deps);
    expect(r).toMatchObject({ ok: false, errores: 1, error: 'facturas: falló' });
    expect(guardarEstado).toHaveBeenCalledTimes(1);
    expect(guardarEstado).toHaveBeenCalledWith({
      sap_credit_notes_raw: { modificada: '2', revisada: hace(0) },
    });
  });

  it('avisa si la tabla cruda no existe', async () => {
    const { deps } = armar();
    deps.consultar.mockResolvedValue([]);
    expect((await refrescarStagingSap(deps)).error).toBe('facturas: no existe sap_invoices_raw');
  });

  it('con el interruptor apagado no consulta nada', async () => {
    const { deps, consultas } = armar();
    deps.flags = { staging_sap_disabled: true };
    expect((await refrescarStagingSap(deps)).ok).toBe(false);
    expect(consultas).toEqual([]);
  });
});

describe('consultas', () => {
  it('no hay staging de ofertas', () => {
    expect(DOCUMENTOS.map((d) => d.cruda)).not.toContain('sap_quotations_raw');
  });

  it('el reemplazo borra e inserta en una transacción, solo los documentos pedidos', () => {
    const sql = sqlReemplazar(FACTURAS, { ids: [7], desde: '2026-12-01', hasta: '2026-12-02' });
    expect(sql).toMatch(/^BEGIN TRANSACTION;\nDELETE FROM .+ WHERE doc_entry IN \(7\);\nINSERT/);
    expect(sql).toContain("AND doc_date BETWEEN DATE '2026-12-01' AND DATE '2026-12-02'");
    expect(sql).toMatch(/COMMIT TRANSACTION;$/);
  });

  it('no filtra por fecha si algún documento no la tiene', () => {
    const rango = { ids: [7], desde: '2026-12-01', hasta: '2026-12-02' };
    expect(sqlReemplazar(FACTURAS, { ...rango, sinFecha: true })).not.toContain('BETWEEN');
    expect(sqlReemplazar(FACTURAS, { ids: [7], desde: null, hasta: null })).not.toContain(
      'BETWEEN'
    );
  });

  it('rechaza números de documento inválidos', () => {
    for (const ids of [[], ['1) OR TRUE --'], [1.5]]) {
      expect(() => sqlReemplazar(FACTURAS, { ids })).toThrow('doc_entry inválido');
    }
  });

  it('sin columnas de folio las deja vacías', () => {
    const sql = sqlRearmar({ ...FACTURAS, sinFolio: true });
    expect(sql).toContain('CAST(NULL AS INT64) AS fol_num_from');
    expect(sql).not.toContain('d.fol_num_from');
  });

  it.each(DOCUMENTOS.map((d) => [d.tabla, d]))(
    '%s: el script usa el mismo SQL que la función',
    (_, d) => {
      const carpeta = new URL('../../bigquery/etapa2/', import.meta.url);
      const archivos = readdirSync(carpeta);
      const script = archivos.find((a) => a.endsWith(`_${d.tabla}.sql`) && /^\d/.test(a)) || '';
      const texto = readFileSync(new URL(script, carpeta), 'utf8').replace(/\r\n/g, '\n');
      expect(texto).toContain(`${sqlRearmar(d)};`);
      expect(archivos).toContain(script.replace('.sql', '_vuelta_atras.sql'));
      expect(archivos).toContain(`control_${d.tabla}.sql`);
    }
  );
});

describe('unirResultados', () => {
  it('queda en error si falla cualquiera de las dos partes', () => {
    const bien = { ok: true, detalle: 'pedidos: sin cambios' };
    expect(unirResultados([bien, { ok: true, detalle: 'SAP sin cambios' }])).toEqual({
      ok: true,
      detalle: 'pedidos: sin cambios; SAP sin cambios',
    });
    expect(unirResultados([bien, { ok: false, errores: 2, error: 'x' }])).toEqual({
      ok: false,
      errores: 2,
      error: 'x',
      detalle: 'pedidos: sin cambios',
    });
  });
});
