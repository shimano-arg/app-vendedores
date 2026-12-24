// @ts-check
// Etapa 2 de la normalización de BigQuery: staging de las colecciones de la app.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  COLECCIONES,
  MARGEN_MS,
  refrescarStaging,
  sqlControl,
  sqlHayNovedades,
  sqlNovedades,
  sqlRearmar,
} from '../../functions/core/staging-app-core.js';

const [PEDIDOS] = COLECCIONES;
// 15:10 en Argentina (UTC-3).
const TARDE = Date.parse('2026-12-28T18:10:00Z');
const hace = (/** @type {number} */ min, desde = TARDE) =>
  new Date(desde - min * 60000).toISOString();

function armar({ hasta = /** @type {string | undefined} */ (hace(5)), nuevas = 0, dif = 0 } = {}) {
  const consultas = /** @type {string[]} */ ([]);
  const guardarEstado = vi.fn(async () => {});
  const deps = {
    consultar: vi.fn(async (/** @type {string} */ sql) => {
      consultas.push(sql);
      if (sql.startsWith('SELECT COUNT(document_name)')) return [{ n: nuevas }];
      if (sql.startsWith('SELECT COUNT(*)')) return [{ n: dif }];
      return [];
    }),
    leerEstado: async () => (hasta ? { pedidos: { hasta } } : undefined),
    guardarEstado,
    flags: /** @type {Record<string, unknown>} */ ({}),
    nowMs: TARDE,
  };
  return { deps, consultas, guardarEstado };
}
const desde = (/** @type {string} */ hasta) => Date.parse(hasta) - MARGEN_MS;

describe('refrescarStaging', () => {
  it('sin filas nuevas no escribe la tabla y avanza la marca', async () => {
    const { deps, consultas, guardarEstado } = armar();
    expect(await refrescarStaging(deps)).toEqual({ ok: true, detalle: 'pedidos: sin cambios' });
    expect(consultas).toEqual([sqlHayNovedades(PEDIDOS, desde(hace(5)))]);
    expect(guardarEstado).toHaveBeenCalledWith({ pedidos: { hasta: hace(0) } });
  });

  it('con filas nuevas pasa solo las novedades', async () => {
    const { deps, consultas } = armar({ nuevas: 3 });
    await refrescarStaging(deps);
    expect(consultas.at(-1)).toBe(sqlNovedades(PEDIDOS, desde(hace(5))));
    expect(consultas).toHaveLength(2);
  });

  it.each([
    ['sin estado', undefined],
    ['con estado ilegible', 'x'],
    ['después de 6 días sin correr', hace(6 * 24 * 60)],
  ])('%s rearma la tabla', async (_, hasta) => {
    const { deps, consultas } = armar();
    deps.leerEstado = async () => (hasta ? { pedidos: { hasta } } : undefined);
    await refrescarStaging(deps);
    expect(consultas).toEqual([sqlRearmar(PEDIDOS)]);
  });

  it('a las 23 controla una sola vez, y rearma solo si hay diferencias', async () => {
    const a23 = Date.parse('2026-12-29T02:01:00Z');
    const bien = armar({ hasta: hace(5, a23) });
    await refrescarStaging({ ...bien.deps, nowMs: a23 });
    expect(bien.consultas.at(-1)).toBe(sqlControl(PEDIDOS, a23 - MARGEN_MS));

    const mal = armar({ hasta: hace(5, a23), dif: 2 });
    const r = await refrescarStaging({ ...mal.deps, nowMs: a23 });
    expect(mal.consultas.at(-1)).toBe(sqlRearmar(PEDIDOS));
    expect(r.detalle).toContain('2 diferencias');

    const segunda = armar({ hasta: new Date(a23).toISOString() });
    await refrescarStaging({ ...segunda.deps, nowMs: a23 + 5 * 60000 });
    expect(segunda.consultas).toHaveLength(1);
  });

  it('si falla, avisa y no avanza la marca; las otras colecciones siguen', async () => {
    const { deps, guardarEstado } = armar({ nuevas: 1 });
    const otra = { nombre: 'visitas', historial: 'visits_raw_raw_changelog', tabla: 'app_visitas' };
    const original = deps.consultar.getMockImplementation();
    deps.consultar.mockImplementation(async (sql) => {
      if (sql.startsWith('MERGE')) throw new Error('falló');
      return /** @type {any} */ (original)(sql);
    });
    const r = await refrescarStaging({ ...deps, colecciones: [PEDIDOS, otra] });
    expect(r).toMatchObject({ ok: false, errores: 1, error: 'pedidos: falló' });
    expect(guardarEstado).toHaveBeenCalledTimes(1);
    expect(guardarEstado).toHaveBeenCalledWith({ visitas: { hasta: hace(0) } });
  });

  it('con el interruptor apagado no consulta nada', async () => {
    const { deps, consultas } = armar();
    deps.flags = { staging_app_disabled: true };
    expect((await refrescarStaging(deps)).ok).toBe(false);
    expect(consultas).toEqual([]);
  });
});

describe('consultas', () => {
  it('las novedades no filtran el historial por fecha: usan APPENDS', () => {
    for (const sql of [sqlHayNovedades(PEDIDOS, TARDE), sqlNovedades(PEDIDOS, TARDE)]) {
      expect(sql).toContain('APPENDS(TABLE `app-vendedores-shimano.shimano_app.pedidos_raw');
      expect(sql).not.toMatch(/WHERE\s+timestamp/);
    }
  });

  it('elige la última versión entre todas las operaciones, sin descartar borrados antes', () => {
    for (const sql of [sqlRearmar(PEDIDOS), sqlNovedades(PEDIDOS, TARDE)]) {
      expect(sql).toMatch(/WHERE TRUE\s+QUALIFY ROW_NUMBER\(\)/);
      expect(sql).toContain("operation = 'DELETE'");
    }
  });

  it('el script de creación es el mismo SQL que usa la función', () => {
    const script = readFileSync(
      new URL('../../bigquery/etapa2/01_app_pedidos.sql', import.meta.url),
      'utf8'
    ).replace(/\r\n/g, '\n');
    expect(script).toContain(`${sqlRearmar(PEDIDOS)};`);
  });
});
