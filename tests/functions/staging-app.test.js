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

const [PEDIDOS, VISITAS, CLIENTES, RENDICIONES, CAMPANIAS] = COLECCIONES;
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
    colecciones: [PEDIDOS],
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
    const original = deps.consultar.getMockImplementation();
    deps.consultar.mockImplementation(async (sql) => {
      if (sql.startsWith('MERGE')) throw new Error('falló');
      return /** @type {any} */ (original)(sql);
    });
    const r = await refrescarStaging({ ...deps, colecciones: [PEDIDOS, VISITAS] });
    expect(r).toMatchObject({ ok: false, errores: 1, error: 'pedidos: falló' });
    expect(guardarEstado).toHaveBeenCalledTimes(1);
    expect(guardarEstado).toHaveBeenCalledWith({ visitas: { hasta: hace(0) } });
  });

  it('al sumar colecciones, la primera corrida arma sus tablas y no toca pedidos', async () => {
    const { deps, consultas, guardarEstado } = armar();
    const nuevas = [VISITAS, CLIENTES, RENDICIONES, CAMPANIAS];
    const r = await refrescarStaging({ ...deps, colecciones: undefined });
    expect(r).toEqual({
      ok: true,
      detalle:
        'pedidos: sin cambios; visitas: rearmada; clientes: rearmada; rendiciones: rearmada; campanias: rearmada',
    });
    expect(consultas).toEqual([
      sqlHayNovedades(PEDIDOS, desde(hace(5))),
      ...nuevas.map((c) => sqlRearmar(c)),
    ]);
    for (const { nombre } of nuevas) {
      expect(guardarEstado).toHaveBeenCalledWith({ [nombre]: { hasta: hace(0) } });
    }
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

  it('clientes se identifica por document_id; las demás, por document_name', () => {
    for (const c of COLECCIONES) {
      const [k, otra] =
        c === CLIENTES ? ['document_id', 'document_name'] : ['document_name', 'document_id'];
      expect(sqlRearmar(c)).toContain(`PARTITION BY ${k} ORDER BY`);
      expect(sqlControl(c, TARDE)).toContain(`USING (${k})`);
      const merge = sqlNovedades(c, TARDE);
      expect(merge).toContain(`PARTITION BY ${k} ORDER BY`);
      expect(merge).toContain(`ON t.${k} = s.${k}`);
      expect(merge).toContain(`${otra} = s.${otra}, timestamp`);
    }
  });

  it.each([
    ['01_app_pedidos.sql', PEDIDOS],
    ['02_app_visitas.sql', VISITAS],
    ['03_app_clientes.sql', CLIENTES],
    ['04_app_rendiciones.sql', RENDICIONES],
    ['05_app_campanias.sql', CAMPANIAS],
  ])('el script %s es el mismo SQL que usa la función', (archivo, coleccion) => {
    const script = readFileSync(
      new URL(`../../bigquery/etapa2/${archivo}`, import.meta.url),
      'utf8'
    ).replace(/\r\n/g, '\n');
    expect(script).toContain(`${sqlRearmar(coleccion)};`);
  });
});
