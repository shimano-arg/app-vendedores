// @ts-check
// Resumen de ventas del mes para el tablero "Dashboard": se rehace cuando
// entran facturas o notas de crédito, no solo en las corridas programadas.
import { describe, expect, it, vi } from 'vitest';
import {
  actualizarResumenVentas,
  idResumen,
  mesArgentina,
  SQL_CAMBIOS,
  sqlLineasDelMes,
  sqlNotasDelMes,
} from '../../functions/core/resumen-ventas-core.js';

const AHORA = Date.parse('2026-12-22T19:30:00Z');
const MES = { anio: 2026, mes: 12 };
const linea = (vendedor = 'ANA PEREZ', neto = 100) => ({
  vendedor,
  importe: neto,
  unidades: 6,
  reel_neto: neto,
  reel_uds: 1,
  canas_neto: 0,
  canas_uds: 2,
  lineas_neto: 0,
  lineas_uds: 3,
});
const guardada = (vendorKey = 'ANA PEREZ', neto = 100) => ({
  vendorKey,
  ...MES,
  importeLineasArsNeto: neto,
  unidadesNeto: 6,
  porFamilia: {
    REEL: { neto, uds: 1 },
    CANAS: { neto: 0, uds: 2 },
    LINEAS: { neto: 0, uds: 3 },
  },
  ncsArs: -5,
  ncsCount: 1,
});

/** @param {any} [o] */
function armar(o = {}) {
  const guardarResumenes = vi.fn(async (/** @type {any} */ _c) => {});
  const guardarEstado = vi.fn(async (/** @type {any} */ _e) => {});
  const consultas = /** @type {string[]} */ ([]);
  const deps = {
    consultar: vi.fn(async (/** @type {string} */ sql) => {
      consultas.push(sql);
      if (sql === SQL_CAMBIOS) return [o.cambios || { facturas: 20, notas: 10 }];
      if (sql === sqlNotasDelMes(MES)) return o.notas || [];
      return o.lineas || [linea()];
    }),
    leerEstado: async () => o.estado,
    guardarEstado,
    leerResumenes: async () => o.resumenes || {},
    guardarResumenes,
    flags: o.flags || {},
    nowMs: AHORA,
  };
  return { deps, consultas, guardarResumenes, guardarEstado };
}
const ESTADO = { facturasHasta: 10, notasHasta: 10, mes: '2026_12' };

describe('actualizarResumenVentas', () => {
  it('con facturas nuevas guarda el total, las unidades y el desglose por familia', async () => {
    const { deps, guardarResumenes, guardarEstado } = armar({ estado: ESTADO });
    const r = await actualizarResumenVentas(deps);
    const { ncsArs: _a, ncsCount: _c, ...esperado } = guardada();
    expect(guardarResumenes).toHaveBeenCalledWith({ ANA_PEREZ_2026_12: esperado });
    expect(guardarEstado).toHaveBeenCalledWith({
      facturasHasta: 20,
      notasHasta: 10,
      mes: '2026_12',
      revisadoEn: new Date(AHORA).toISOString(),
    });
    expect(r).toEqual({ ok: true, detalle: '1 vendedores actualizados' });
  });

  it('sin documentos nuevos no recalcula, pero anota que revisó', async () => {
    const { deps, consultas, guardarResumenes, guardarEstado } = armar({
      estado: { ...ESTADO, facturasHasta: 20 },
    });
    expect(await actualizarResumenVentas(deps)).toEqual({ ok: true, detalle: 'sin cambios' });
    expect(consultas).toEqual([SQL_CAMBIOS]);
    expect(guardarResumenes).not.toHaveBeenCalled();
    expect(guardarEstado).toHaveBeenCalledWith({ revisadoEn: new Date(AHORA).toISOString() });
  });

  it('al cambiar de mes recalcula aunque no haya documentos nuevos', async () => {
    const { deps, consultas } = armar({
      estado: { facturasHasta: 20, notasHasta: 10, mes: '2026_11' },
    });
    await actualizarResumenVentas(deps);
    expect(consultas).toContain(sqlLineasDelMes(MES));
  });

  it('consulta las notas de crédito solo si cambiaron', async () => {
    const sin = armar({ estado: ESTADO });
    await actualizarResumenVentas(sin.deps);
    expect(sin.consultas).not.toContain(sqlNotasDelMes(MES));

    const con = armar({
      estado: ESTADO,
      cambios: { facturas: 10, notas: 11 },
      notas: [{ vendedor: 'ANA PEREZ', ncs_ars: -7, ncs: 2 }],
    });
    await actualizarResumenVentas(con.deps);
    expect(con.guardarResumenes.mock.calls[0][0].ANA_PEREZ_2026_12).toMatchObject({
      ncsArs: -7,
      ncsCount: 2,
    });
  });

  it('no vuelve a escribir lo que quedó igual (cada escritura la leen todos)', async () => {
    const { deps, guardarResumenes } = armar({
      estado: ESTADO,
      lineas: [linea('ANA PEREZ', 100.0000001)],
      resumenes: { ANA_PEREZ_2026_12: guardada() },
    });
    await actualizarResumenVentas(deps);
    expect(guardarResumenes).not.toHaveBeenCalled();
  });

  it('pone en cero al vendedor que se quedó sin ventas en el mes', async () => {
    const { deps, guardarResumenes } = armar({
      estado: ESTADO,
      resumenes: { ANA_PEREZ_2026_12: guardada(), LUIS_GOMEZ_2026_12: guardada('LUIS GOMEZ') },
    });
    await actualizarResumenVentas(deps);
    const c = guardarResumenes.mock.calls[0][0];
    expect(Object.keys(c)).toEqual(['LUIS_GOMEZ_2026_12']);
    expect(c.LUIS_GOMEZ_2026_12).toMatchObject({
      importeLineasArsNeto: 0,
      unidadesNeto: 0,
      facturadoArsNeto: 0,
      ncsArs: 0,
      ncsCount: 0,
      facturasCount: 0,
      porFamilia: { REEL: { neto: 0, uds: 0 } },
    });
  });

  it('si la consulta vuelve vacía y había ventas, no borra nada y avisa', async () => {
    const { deps, guardarResumenes, guardarEstado } = armar({
      estado: ESTADO,
      lineas: [],
      resumenes: { ANA_PEREZ_2026_12: guardada() },
    });
    expect((await actualizarResumenVentas(deps)).ok).toBe(false);
    expect(guardarResumenes).not.toHaveBeenCalled();
    expect(guardarEstado).not.toHaveBeenCalled();
  });

  it('se puede apagar', async () => {
    const { deps, consultas } = armar({ flags: { resumen_ventas_disabled: true } });
    expect(await actualizarResumenVentas(deps)).toEqual({ ok: false, error: 'apagada a mano' });
    expect(consultas).toEqual([]);
  });
});

describe('mes e identificador', () => {
  it('usa el mes de Argentina, no el de UTC', () => {
    expect(mesArgentina(Date.parse('2027-01-01T01:00:00Z'))).toEqual(MES);
    expect(mesArgentina(Date.parse('2027-01-01T04:00:00Z'))).toEqual({ anio: 2027, mes: 1 });
  });
  it('arma el mismo identificador que lee el tablero', () => {
    expect(idResumen('Gonzalo de la Rosa', { anio: 2026, mes: 7 })).toBe(
      'GONZALO_DE_LA_ROSA_2026_07'
    );
  });
  it('en diciembre consulta hasta el 1 de enero', () => {
    expect(sqlLineasDelMes(MES)).toContain("doc_date >= '2026-12-01' AND doc_date < '2027-01-01'");
  });
});
