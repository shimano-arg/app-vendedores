import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TRABAJOS } from '../../functions/core/reloj-github-core.js';
import {
  evaluarSync,
  resumirSincronizaciones,
  SINCRONIZACIONES,
  textoFrecuencia,
} from '../../src/pure/sync-status.js';

const AHORA = Date.parse('2026-01-05T12:00:00Z');
const hace = (min) => new Date(AHORA - min * 60000).toISOString();
const entrada = (min, extra) => ({
  ultimaCorrida: hace(min),
  ultimaOk: hace(min),
  ok: true,
  errores: 0,
  ...extra,
});

describe('evaluarSync', () => {
  it.each([
    ['al día', entrada(6), 5, 'green'],
    ['errores parciales', entrada(6, { errores: 2 }), 5, 'yellow'],
    ['falló la última, hay una buena reciente', entrada(8, { ok: false }), 5, 'yellow'],
    ['dejó de correr', entrada(40), 5, 'red'],
    ['nunca salió bien', { ultimaCorrida: hace(1), ok: false }, 5, 'red'],
    ['diaria, corrió ayer', entrada(24 * 60), 1440, 'green'],
    ['diaria, se salteó un día', entrada(30 * 60), 1440, 'red'],
    ['la de cada minuto tolera un corte corto', entrada(9), 1, 'green'],
    ['sin datos', null, 5, 'unknown'],
  ])('%s', (_n, e, cada, salud) => {
    expect(evaluarSync(e, cada, AHORA).salud).toBe(salud);
  });
});

describe('resumirSincronizaciones', () => {
  it('muestra todas aunque no haya datos', () => {
    const r = resumirSincronizaciones(null, AHORA);
    expect(r.filas).toHaveLength(SINCRONIZACIONES.length);
    expect(r.conProblemas).toBe(0);
  });

  it('si falla muestra el error en lugar del resumen', () => {
    const doc = { syncs: { stock: entrada(60, { ok: false, error: 'HTTP 401', detalle: 'x' }) } };
    const r = resumirSincronizaciones(doc, AHORA);
    expect(r.conProblemas).toBe(1);
    expect(r.filas.find((f) => f.clave === 'stock')).toMatchObject({ detalle: 'HTTP 401' });
  });

  it('las claves y frecuencias coinciden con las funciones publicadas', () => {
    const src = readFileSync('functions/index.js', 'utf8');
    const a = Object.fromEntries(
      src
        .split('export const ')
        .filter((f) => /^\w+ = onSchedule\(/.test(f) && f.includes("conEstado('"))
        .map((f) => [
          /conEstado\('(\w+)'/.exec(f)[1],
          Number(/schedule: 'every (\d+) minutes'/.exec(f)?.[1]) || 1440,
        ])
    );
    const propias = SINCRONIZACIONES.filter((s) => !s.clave.startsWith('gh'));
    expect(a).toEqual(Object.fromEntries(propias.map((s) => [s.clave, s.cadaMin])));
  });

  it('cada trabajo de GitHub tiene su fila, con el hueco máximo de su horario', () => {
    const DIA = 1440;
    const hueco = (h) => {
      if (h.cada) return h.cada;
      const min = (h.dias || [0, 1, 2, 3, 4, 5, 6])
        .flatMap((d) =>
          h.horas.map((t) => d * DIA + Number(t.slice(0, 2)) * 60 + Number(t.slice(3)))
        )
        .sort((x, y) => x - y);
      return Math.max(...min.map((m, i) => (min[i + 1] ?? min[0] + 7 * DIA) - m));
    };
    const filas = SINCRONIZACIONES.filter((s) => s.clave.startsWith('gh'));
    expect(Object.fromEntries(filas.map((s) => [s.clave, s.cadaMin]))).toEqual(
      Object.fromEntries(TRABAJOS.map((t) => [t.clave, hueco(t.horario)]))
    );
  });
});

it('textoFrecuencia', () => {
  expect([5, 60, 120, 1440].map(textoFrecuencia)).toEqual([
    'cada 5 min',
    'cada hora',
    'cada 2 h',
    '1 vez por día',
  ]);
});

describe('evaluarSync fuera de horario', () => {
  // Argentina es UTC-3.
  const ar = (iso) => Date.parse(`${iso}-03:00`);
  const e = (ms) => ({
    ultimaCorrida: new Date(ms).toISOString(),
    ultimaOk: new Date(ms).toISOString(),
    ok: true,
    errores: 0,
  });
  const LUNES_23 = ar('2026-01-05T23:00:00');
  const LUNES_10 = ar('2026-01-05T10:00:00');
  const LUNES_08_05 = ar('2026-01-05T08:05:00');

  it('de noche, la de cada minuto con 15 min sin correr está bien', () => {
    expect(evaluarSync(e(LUNES_23 - 15 * 60000), 1, LUNES_23, 15).salud).toBe('green');
  });
  it('de noche, pasadas tres vueltas nocturnas, se marca detenida', () => {
    expect(evaluarSync(e(LUNES_23 - 50 * 60000), 1, LUNES_23, 15).salud).toBe('red');
  });
  it('en horario sigue el criterio de siempre', () => {
    expect(evaluarSync(e(LUNES_10 - 15 * 60000), 1, LUNES_10, 15).salud).toBe('red');
  });
  it('al abrir a las 8, una corrida nocturna reciente no se marca roja', () => {
    expect(evaluarSync(e(ar('2026-01-05T07:50:00')), 1, LUNES_08_05, 15).salud).toBe('green');
  });
  it('sin frecuencia nocturna, igual que antes', () => {
    expect(evaluarSync(e(LUNES_23 - 15 * 60000), 1, LUNES_23).salud).toBe('red');
  });
  it('planificador y stock declaran su frecuencia nocturna', () => {
    const por = Object.fromEntries(SINCRONIZACIONES.map((s) => [s.clave, s.cadaMinFuera]));
    expect(por.plannerRapido).toBe(15);
    expect(por.stock).toBe(20);
  });
  it('la fila muestra la frecuencia de noche', () => {
    const f = resumirSincronizaciones(null, LUNES_23).filas.find((x) => x.clave === 'stock');
    expect(f.frecuencia).toBe('cada 5 min (de noche y domingos, cada 20 min)');
  });
});

// Pedido de Mariano (2026-12-22): el control de sobreasignación salía en rojo
// "Falla" todos los días porque encontraba cosas. Ahora corre bien y deja sus
// totales: amarillo con el número; rojo solo si no pudo correr.
describe('controles con hallazgos', () => {
  const conHallazgos = (h, extra) =>
    entrada(60, {
      hallazgos: { at: hace(59), total: 13, texto: '8 productos con stock de menos', ...h },
      ...extra,
    });
  it('corrió bien y encontró cosas: amarillo con el número', () => {
    const r = evaluarSync(conHallazgos(), 1440, AHORA);
    expect(r).toEqual({ salud: 'yellow', texto: '13 para mirar' });
  });
  it('sin hallazgos: verde', () => {
    expect(evaluarSync(conHallazgos({ total: 0 }), 1440, AHORA).salud).toBe('green');
  });
  it('hallazgos de una corrida anterior: no cuentan', () => {
    expect(evaluarSync(conHallazgos({ at: hace(2000) }), 1440, AHORA).salud).toBe('green');
  });
  it('si dejó de correr sigue en rojo aunque tenga hallazgos', () => {
    const e = { ...conHallazgos(), ultimaCorrida: hace(30 * 60), ultimaOk: hace(30 * 60) };
    e.hallazgos.at = hace(30 * 60 - 1);
    expect(evaluarSync(e, 1440, AHORA).salud).toBe('red');
  });
  it('la fila muestra el texto de los hallazgos', () => {
    const doc = { syncs: { ghControlAsignacion: conHallazgos() } };
    const fila = resumirSincronizaciones(doc, AHORA).filas.find(
      (f) => f.clave === 'ghControlAsignacion'
    );
    expect(fila.detalle).toBe('8 productos con stock de menos');
    expect(resumirSincronizaciones(doc, AHORA).conProblemas).toBe(0);
  });
});
