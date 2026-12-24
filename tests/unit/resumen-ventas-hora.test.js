// @ts-check
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { textoActualizado } from '../../src/pure/sync-status.js';

const AHORA = Date.parse('2026-12-22T19:50:00Z');

describe('textoActualizado', () => {
  it('hoy: solo la hora, en horario de Argentina', () => {
    expect(textoActualizado('2026-12-22T19:45:00Z', AHORA)).toBe('Actualizado a las 16:45');
  });
  it('otro día: con la fecha, para que se note el atraso', () => {
    expect(textoActualizado('2026-12-22T01:05:00Z', AHORA)).toBe(
      'Actualizado el 21/12 a las 22:05'
    );
  });
  it('sin dato no muestra nada', () => {
    expect(textoActualizado(undefined, AHORA)).toBe('');
    expect(textoActualizado('x', AHORA)).toBe('');
  });
});

describe('tablero Dashboard', () => {
  const src = readFileSync(new URL('../../src/domains/dashboard.js', import.meta.url), 'utf8');
  it('no promete más una actualización cada 30 minutos', () => {
    expect(src).not.toMatch(/cada 30 min/);
  });
  it('muestra la hora en el resumen del equipo y en el mes en curso', () => {
    expect(src.match(/_horaResumenHtml\(/g)?.length).toBeGreaterThanOrEqual(3);
  });
  it('deja de escuchar la hora al cerrar', () => {
    const cerrar = src.slice(src.indexOf('window.closeDashboardModal ='));
    expect(cerrar.slice(0, 300)).toContain('_unsubHoraResumen()');
  });
});
