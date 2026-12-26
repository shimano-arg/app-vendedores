import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  DATASET,
  leerSelect,
  MODELOS,
  refrescarModelo,
  sqlPreparar,
  sqlPublicar,
  sqlRevisar,
  sqlTablas,
} from '../../functions/core/modelo-core.js';

// 15:10 en Argentina (UTC-3).
const TARDE = Date.parse('2026-12-28T18:10:00Z');
const BANCO = MODELOS.find((m) => m.tabla === 'dim_banco');
const FECHA = MODELOS.find((m) => m.tabla === 'dim_fecha');
/** Lee otra tabla del modelo. */
const HIJA = { ...BANCO, fuentes: [`${DATASET}.dim_fecha`] };

/** Un BigQuery de mentira con las tablas `ms` y el resultado de la revisión. */
function armar({ modelos = [BANCO], tablas = {}, revision = {}, estado = {}, flags = {} } = {}) {
  const guardado = structuredClone(estado);
  const existentes = {
    'shimano_app.sap_banks_raw': { ms: 1, filas: 86 },
    ...tablas,
  };
  const consultar = vi.fn(async (sql) => {
    const ds = sql.match(/`app-vendedores-shimano\.(\w+)\.__TABLES__`/)?.[1];
    if (ds) {
      return Object.entries(existentes)
        .filter(([t]) => t.startsWith(`${ds}.`))
        .map(([t, v]) => ({ table_id: t.split('.')[1], ...v }));
    }
    if (sql.startsWith('SELECT COUNT(*) AS filas')) {
      return [{ filas: 86, repetidas: 0, vacias: 0, ...revision }];
    }
    const creada = sql.match(
      /CREATE OR REPLACE TABLE `app-vendedores-shimano\.shimano_model\.(\w+)` COPY/
    );
    if (creada) existentes[`${DATASET}.${creada[1]}`] = { ms: 99, filas: 86 };
    return [];
  });
  const correr = (nowMs = TARDE) =>
    refrescarModelo({
      consultar,
      leerEstado: async () => guardado,
      guardarEstado: async (e) => void Object.assign(guardado, e),
      flags,
      nowMs,
      modelos,
    });
  const escrituras = () =>
    consultar.mock.calls.map(([s]) => s).filter((s) => /^(CREATE|DROP)/.test(s));
  return { correr, consultar, escrituras, existentes, guardado };
}

describe('refrescarModelo', () => {
  it('prepara, revisa y recién después publica', async () => {
    const { correr, consultar } = armar();
    expect(await correr()).toEqual({ ok: true, detalle: 'rearmadas: dim_banco' });
    expect(consultar.mock.calls.map(([s]) => s).slice(-3)).toEqual([
      sqlPreparar(BANCO),
      sqlRevisar(BANCO),
      sqlPublicar(BANCO),
    ]);
  });

  it('sin cambios solo mira las fechas de las tablas', async () => {
    const { correr, consultar } = armar();
    await correr();
    consultar.mockClear();
    expect(await correr()).toEqual({ ok: true, detalle: 'sin cambios' });
    expect(consultar.mock.calls.map(([s]) => s).sort()).toEqual(
      [sqlTablas(DATASET), sqlTablas('shimano_app')].sort()
    );
  });

  it('rearma si cambió la fuente o el día de Argentina', async () => {
    const { correr, existentes } = armar();
    await correr();
    existentes['shimano_app.sap_banks_raw'].ms = 2;
    expect((await correr()).detalle).toBe('rearmadas: dim_banco');
    // 23:30 en Argentina ya es el día siguiente en UTC: no cuenta como otro día.
    expect((await correr(Date.parse('2026-12-29T02:30:00Z'))).detalle).toBe('sin cambios');
    expect((await correr(Date.parse('2026-12-29T03:05:00Z'))).detalle).toBe('rearmadas: dim_banco');
  });

  it('la tabla que lee otra del modelo se rearma una sola vez', async () => {
    const { correr } = armar({ modelos: [FECHA, HIJA] });
    expect((await correr()).detalle).toBe('rearmadas: dim_fecha, dim_banco');
    expect((await correr()).detalle).toBe('sin cambios');
  });

  it('vuelve a crear una tabla que ya no existe', async () => {
    const { correr, existentes } = armar();
    await correr();
    delete existentes[`${DATASET}.dim_banco`];
    expect((await correr()).detalle).toBe('rearmadas: dim_banco');
  });

  it.each([
    ['claves repetidas', { repetidas: 2 }, 'dim_banco: 2 claves repetidas'],
    ['claves vacías', { vacias: 1 }, 'dim_banco: 1 claves vacías'],
    ['ninguna fila', { filas: 0 }, 'dim_banco: quedó vacía'],
    ['una caída de filas', { filas: 80 }, 'dim_banco: bajó de 100 a 80 filas'],
  ])('con %s no publica y conserva la anterior', async (_, revision, error) => {
    const { correr, escrituras, guardado } = armar({
      tablas: { [`${DATASET}.dim_banco`]: { ms: 5, filas: 100 } },
      revision,
    });
    expect(await correr()).toEqual({ ok: false, errores: 1, error });
    expect(escrituras()).toEqual([sqlPreparar(BANCO)]);
    expect(guardado).toEqual({});
  });

  it.each([
    ['de 5 a 4', 5, 4],
    ['de 1 a 0', 1, 0],
  ])('una tabla que puede achicarse se publica al bajar %s', async (_, antes, filas) => {
    const campanias = { ...BANCO, puedeAchicarse: true };
    const { correr, escrituras } = armar({
      modelos: [campanias],
      tablas: { [`${DATASET}.dim_banco`]: { ms: 5, filas: antes } },
      revision: { filas },
    });
    expect((await correr()).ok).toBe(true);
    expect(escrituras()).toContain(sqlPublicar(campanias));
  });

  it('una falla no frena a las demás tablas', async () => {
    const sinFuente = { ...BANCO, tabla: 'dim_fecha', fuentes: ['shimano_app.no_existe'] };
    const { correr, escrituras } = armar({ modelos: [sinFuente, BANCO] });
    const r = await correr();
    expect(r.error).toBe('dim_fecha: falta la fuente shimano_app.no_existe');
    expect(escrituras()).toContain(sqlPublicar(BANCO));
  });

  it('con el interruptor apagado no consulta nada', async () => {
    const { correr, consultar } = armar({ flags: { modelo_bq_disabled: true } });
    expect(await correr()).toEqual({ ok: false, error: 'apagada a mano' });
    expect(consultar).not.toHaveBeenCalled();
  });
});

describe('tablas del modelo', () => {
  const carpeta = new URL('../../bigquery/etapa3/', import.meta.url);

  it('cada SQL tiene su entrada, su control y su vuelta atrás', () => {
    const archivos = readdirSync(new URL('../../functions/modelo/', import.meta.url));
    expect(archivos.sort()).toEqual(MODELOS.map((m) => `${m.tabla}.sql`).sort());
    for (const { tabla } of MODELOS) {
      expect(existsSync(new URL(`control_${tabla}.sql`, carpeta)), tabla).toBe(true);
      expect(existsSync(new URL(`${tabla}_vuelta_atras.sql`, carpeta)), tabla).toBe(true);
    }
  });

  it('declara como fuente todas las tablas que lee, y las del modelo van antes', () => {
    MODELOS.forEach((m, i) => {
      const leidas = new Set(
        [...leerSelect(m.tabla).matchAll(/`app-vendedores-shimano\.(\w+\.\w+)`/g)].map((x) => x[1])
      );
      // Vista con la lista escrita adentro: no tiene tabla de origen.
      leidas.delete('shimano_app.dim_intercompany');
      // app_altas es una vista: su fecha es la de la tabla que lee.
      if (leidas.delete('shimano_stg.app_altas'))
        leidas.add('shimano_app.client_applications_vigente');
      expect([...leidas].sort(), m.tabla).toEqual([...m.fuentes].sort());
      MODELOS.slice(i).forEach((otra) => {
        expect(m.fuentes, m.tabla).not.toContain(`${DATASET}.${otra.tabla}`);
      });
    });
  });

  it('las tablas a mano se siembran sin pisar, no las escribe la función y su borrado guarda copia', () => {
    const manuales = readdirSync(carpeta)
      .map((f) => /^sembrar_(\w+)\.sql$/.exec(f)?.[1])
      .filter(Boolean);
    expect(manuales.length).toBeGreaterThan(0);
    for (const t of manuales) {
      const leer = (f) => readFileSync(new URL(f, carpeta), 'utf8');
      expect(leer(`sembrar_${t}.sql`), t).toContain('CREATE TABLE IF NOT EXISTS');
      expect(leer(`${t}_vuelta_atras.sql`), t).toMatch(/_respaldo_\w+` COPY [^;]+;\s*DROP TABLE/);
      expect(existsSync(new URL(`control_${t}.sql`, carpeta)), t).toBe(true);
      expect(MODELOS.map((m) => m.tabla)).not.toContain(t);
    }
  });

  it('solo las tablas de campañas, que se borran desde la app, van sin freno de filas', () => {
    expect(MODELOS.filter((m) => m.puedeAchicarse).map((m) => m.tabla)).toEqual([
      'dim_campania',
      'puente_campania_articulo',
    ]);
  });

  it('ningún archivo lleva códigos de clientes', () => {
    const conCodigo = /['"](C|EMPL)\d{8,11}['"]/;
    for (const f of readdirSync(carpeta)) {
      expect(readFileSync(new URL(f, carpeta), 'utf8'), f).not.toMatch(conCodigo);
    }
    for (const { tabla } of MODELOS) expect(leerSelect(tabla), tabla).not.toMatch(conCodigo);
  });
});
