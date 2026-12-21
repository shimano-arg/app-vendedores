import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  conHorario,
  debeCorrer,
  esHorarioHabil,
  HORARIO_HABIL,
} from '../../functions/core/horario-habil.js';
import * as cliente from '../../src/pure/horario-habil.js';

// Argentina es UTC-3: 13:00 UTC = 10:00 en Argentina.
const ar = (iso) => Date.parse(`${iso}-03:00`);
const LUNES_10 = ar('2026-01-05T10:00:00');
const LUNES_22 = ar('2026-01-05T22:00:00');
const DOMINGO_12 = ar('2026-01-04T12:00:00');
const SABADO_19_59 = ar('2026-01-10T19:59:00');
const SABADO_20 = ar('2026-01-10T20:00:00');
const LUNES_07_59 = ar('2026-01-05T07:59:00');
const LUNES_08 = ar('2026-01-05T08:00:00');
// 21:30 del lunes en Argentina ya es martes en UTC.
const LUNES_21_30 = ar('2026-01-05T21:30:00');
const MIN = 60000;

describe('esHorarioHabil', () => {
  it.each([
    ['lunes 10:00', LUNES_10, true],
    ['lunes 22:00', LUNES_22, false],
    ['domingo 12:00', DOMINGO_12, false],
    ['sábado 19:59', SABADO_19_59, true],
    ['sábado 20:00', SABADO_20, false],
    ['lunes 07:59', LUNES_07_59, false],
    ['lunes 08:00', LUNES_08, true],
    ['lunes 21:30 (en UTC ya es martes)', LUNES_21_30, false],
  ])('%s', (_n, ms, esperado) => {
    expect(esHorarioHabil(ms)).toBe(esperado);
  });

  it('el horario es de 8 a 20, de lunes a sábado', () => {
    expect(HORARIO_HABIL).toEqual({ desde: 8, hasta: 20, dias: [1, 2, 3, 4, 5, 6] });
  });
});

describe('debeCorrer', () => {
  it('en horario corre siempre', () => {
    expect(debeCorrer(LUNES_10, LUNES_10 - MIN, 15)).toBe(true);
  });
  it('fuera de horario no corre si la última fue hace poco', () => {
    expect(debeCorrer(LUNES_22, LUNES_22 - 5 * MIN, 15)).toBe(false);
  });
  it('fuera de horario corre cuando pasó la frecuencia nocturna (con un minuto de margen)', () => {
    expect(debeCorrer(LUNES_22, LUNES_22 - 14 * MIN, 15)).toBe(true);
    expect(debeCorrer(LUNES_22, LUNES_22 - 13 * MIN, 15)).toBe(false);
  });
  it('sin corrida previa corre', () => {
    expect(debeCorrer(DOMINGO_12, null, 30)).toBe(true);
  });
  it('con interruptor apagado corre siempre', () => {
    expect(debeCorrer(LUNES_22, LUNES_22 - MIN, 15, { desactivado: true })).toBe(true);
  });
});

/** Base falsa: feature_flags y sync_status. */
function base({ flags = {}, ultima = null, fallaLectura = false } = {}) {
  const docs = {
    'app_config/feature_flags': flags,
    'app_config/sync_status': ultima ? { syncs: { stock: { ultimaCorrida: ultima } } } : {},
  };
  return {
    doc: (ruta) => ({
      get: async () => {
        if (fallaLectura) throw new Error('sin red');
        return { data: () => docs[ruta] };
      },
    }),
  };
}

describe('conHorario', () => {
  const armar = (db, now) => {
    const sap = vi.fn(async () => {
      throw new Error('no debería llamar a SAP');
    });
    const fn = conHorario(
      { getDb: () => db, clave: 'stock', cadaMinFuera: 20, now: () => now },
      sap
    );
    return { sap, fn };
  };

  it('fuera de horario y con corrida reciente: omite sin llamar a SAP', async () => {
    const a = armar(base({ ultima: new Date(LUNES_22 - 5 * MIN).toISOString() }), LUNES_22);
    await expect(a.fn()).resolves.toEqual({ omitida: true });
    expect(a.sap).not.toHaveBeenCalled();
  });

  it('fuera de horario y pasada la frecuencia nocturna: corre', async () => {
    const sap = vi.fn(async () => 'corrió');
    const db = base({ ultima: new Date(LUNES_22 - 25 * MIN).toISOString() });
    const fn = conHorario(
      { getDb: () => db, clave: 'stock', cadaMinFuera: 20, now: () => LUNES_22 },
      sap
    );
    await expect(fn()).resolves.toBe('corrió');
    expect(sap).toHaveBeenCalledOnce();
  });

  it('en horario corre sin mirar la última corrida', async () => {
    const sap = vi.fn(async () => 'corrió');
    const db = base({ ultima: new Date(LUNES_10 - MIN).toISOString() });
    const fn = conHorario(
      { getDb: () => db, clave: 'stock', cadaMinFuera: 20, now: () => LUNES_10 },
      sap
    );
    await expect(fn()).resolves.toBe('corrió');
  });

  it('con horario_habil_disabled en true corre como hoy', async () => {
    const sap = vi.fn(async () => 'corrió');
    const db = base({
      flags: { horario_habil_disabled: true },
      ultima: new Date(LUNES_22 - MIN).toISOString(),
    });
    const fn = conHorario(
      { getDb: () => db, clave: 'stock', cadaMinFuera: 20, now: () => LUNES_22 },
      sap
    );
    await expect(fn()).resolves.toBe('corrió');
  });

  it('si no puede leer la base, corre (ante la duda, como hoy)', async () => {
    const sap = vi.fn(async () => 'corrió');
    const fn = conHorario(
      {
        getDb: () => base({ fallaLectura: true }),
        clave: 'stock',
        cadaMinFuera: 20,
        now: () => LUNES_22,
      },
      sap
    );
    await expect(fn()).resolves.toBe('corrió');
  });

  it('acepta otra fuente para la última corrida (control de salud de SAP)', async () => {
    const leerUltima = vi.fn(async () => new Date(LUNES_22 - 10 * MIN).toISOString());
    const sap = vi.fn();
    const fn = conHorario(
      { getDb: () => base(), clave: 'saludSap', cadaMinFuera: 30, now: () => LUNES_22, leerUltima },
      sap
    );
    await expect(fn()).resolves.toEqual({ omitida: true });
    expect(sap).not.toHaveBeenCalled();
  });
});

describe('copia del navegador', () => {
  it('el navegador usa el mismo horario que el servidor', () => {
    expect(cliente.HORARIO_HABIL).toEqual(HORARIO_HABIL);
    for (const ms of [LUNES_10, LUNES_22, DOMINGO_12, SABADO_20, LUNES_08, LUNES_21_30]) {
      expect(cliente.esHorarioHabil(ms)).toBe(esHorarioHabil(ms));
    }
  });
});

describe('funciones programadas', () => {
  const index = readFileSync(new URL('../../functions/index.js', import.meta.url), 'utf8');
  it.each([
    ['plannerFastSyncToApp', 'plannerRapido', 15],
    ['syncSapCatalogStockCF', 'stock', 20],
    ['checkSapSlHealthCF', 'saludSap', 30],
  ])('%s pasa por el horario', (nombre, clave, cada) => {
    const desde = index.indexOf(`export const ${nombre} = onSchedule(`);
    expect(desde).toBeGreaterThan(-1);
    const hasta = index.indexOf('\nexport const ', desde + 10);
    const cuerpo = index.slice(desde, hasta).replace(/\s+/g, ' ');
    expect(cuerpo).toMatch(
      new RegExp(
        `conHorario\\( \\{ getDb: getFirestore, clave: '${clave}', cadaMinFuera: ${cada}[ ,}]`
      )
    );
  });
});
