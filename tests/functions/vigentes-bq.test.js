// @ts-check
// Mejora de velocidad 1, paso A: tabla con la versión actual de cada ficha de
// cliente, para que v_ventas_lineas no recorra todo el historial de cambios.
import { describe, expect, it, vi } from 'vitest';
import {
  horaArgentina,
  refrescarVigentes,
  SQL_REARMAR,
  SQL_ULTIMO_CAMBIO,
} from '../../functions/core/vigentes-bq-core.js';

// 15:10 y 23:10 en Argentina (UTC-3).
const TARDE = Date.parse('2026-12-22T18:10:00Z');
const NOCHE = Date.parse('2027-01-02T02:10:00Z');

function armar({ ultimo = '2026-12-22T17:00:00.000Z', estado = {}, flags = {} } = {}) {
  const consultas = /** @type {string[]} */ ([]);
  const guardado = vi.fn(async () => {});
  const deps = {
    consultar: vi.fn(async (/** @type {string} */ sql) => {
      consultas.push(sql);
      return sql === SQL_ULTIMO_CAMBIO ? [{ ultimo }] : [];
    }),
    leerEstado: vi.fn(async () => estado),
    guardarEstado: guardado,
    flags,
    nowMs: TARDE,
  };
  return { deps, consultas, guardado };
}

describe('refrescarVigentes', () => {
  it('rearma la tabla cuando hubo cambios después del último armado', async () => {
    const { deps, consultas, guardado } = armar({
      estado: { fuenteHasta: '2026-12-22T16:00:00.000Z' },
    });
    const r = await refrescarVigentes(deps);
    expect(consultas).toEqual([SQL_ULTIMO_CAMBIO, SQL_REARMAR]);
    expect(guardado).toHaveBeenCalledWith({
      fuenteHasta: '2026-12-22T17:00:00.000Z',
      rearmadaEn: new Date(TARDE).toISOString(),
    });
    expect(r).toEqual({ ok: true, detalle: 'rearmada' });
  });

  it('no rearma si no hubo cambios: solo lee la fecha del último cambio', async () => {
    const { deps, consultas, guardado } = armar({
      estado: { fuenteHasta: '2026-12-22T17:00:00.000Z' },
    });
    const r = await refrescarVigentes(deps);
    expect(consultas).toEqual([SQL_ULTIMO_CAMBIO]);
    expect(guardado).not.toHaveBeenCalled();
    expect(r).toEqual({ ok: true, detalle: 'sin cambios' });
  });

  it('la primera vez, sin estado guardado, rearma', async () => {
    const { deps, consultas } = armar();
    await refrescarVigentes(deps);
    expect(consultas).toContain(SQL_REARMAR);
  });

  it('a las 23 rearma siempre, aunque no haya cambios (cambios que llegaron tarde)', async () => {
    const { deps, consultas } = armar({ estado: { fuenteHasta: '2026-12-22T17:00:00.000Z' } });
    const r = await refrescarVigentes({ ...deps, nowMs: NOCHE });
    expect(consultas).toContain(SQL_REARMAR);
    expect(r).toEqual({ ok: true, detalle: 'rearmada (noche)' });
  });

  it('con el interruptor apagado no consulta nada', async () => {
    const { deps, consultas } = armar({ flags: { vigentes_bq_disabled: true } });
    const r = await refrescarVigentes(deps);
    expect(consultas).toEqual([]);
    expect(r).toEqual({ ok: false, error: 'apagada a mano' });
  });

  it('si falla el rearmado, no guarda el estado y el error sube', async () => {
    const { deps, guardado } = armar();
    deps.consultar.mockImplementation(async (sql) => {
      if (sql === SQL_REARMAR) throw new Error('falló');
      return [{ ultimo: '2026-12-22T17:00:00.000Z' }];
    });
    await expect(refrescarVigentes(deps)).rejects.toThrow('falló');
    expect(guardado).not.toHaveBeenCalled();
  });
});

describe('consultas', () => {
  it('la fecha del último cambio lee solo la columna timestamp del historial', () => {
    expect(SQL_ULTIMO_CAMBIO).toMatch(
      /SELECT MAX\(timestamp\) AS ultimo FROM `app-vendedores-shimano\.shimano_app\.client_applications_raw_raw_changelog`/
    );
  });

  it('la tabla se arma desde la vista de la extensión, la misma que leía v_ventas_lineas', () => {
    expect(SQL_REARMAR).toMatch(
      /CREATE OR REPLACE TABLE `app-vendedores-shimano\.shimano_app\.client_applications_vigente`/
    );
    expect(SQL_REARMAR).toMatch(
      /SELECT \* FROM `app-vendedores-shimano\.shimano_app\.client_applications_raw_raw_latest`/
    );
  });
});

describe('horaArgentina', () => {
  it('usa la hora de Buenos Aires', () => {
    expect(horaArgentina(TARDE)).toBe(15);
    expect(horaArgentina(NOCHE)).toBe(23);
  });
});
