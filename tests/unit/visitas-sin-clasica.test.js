// Decisión de Mariano (2026-12-22): se elimina la Visita Clásica y el Contacto
// Clásico. Visita y Contactado abren directo la versión rápida (lista para
// tildar). La pantalla clásica queda solo para ver "Mis visitas" y abrir una
// visita ya cargada.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const INDEX = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const VISITAS = readFileSync(new URL('../../src/domains/visitas.js', import.meta.url), 'utf8');
const RUTAS = readFileSync(new URL('../../src/domains/rutas.js', import.meta.url), 'utf8');

/** Texto de una función: hasta `};` (asignada) o `}` en columna 0 (declarada). */
function cuerpo(src, firma, fin = '\n};') {
  const a = src.indexOf(firma);
  expect(a, firma).toBeGreaterThan(-1);
  return src.slice(a, src.indexOf(fin, a));
}

describe('sin Visita Clásica ni Contacto Clásico', () => {
  it('Visita y Contactado abren directo la versión rápida (sin elegir clásica)', () => {
    const f = cuerpo(INDEX, 'window.openVisitaChoice = function(mode){');
    expect(f).toContain('openQuickVisitaModal(');
    expect(f).not.toContain("getElementById('visita-choice-modal').classList.add('open')");
  });
  it('la pantalla clásica ya no tiene la pestaña "Nueva visita" y abre en "Mis visitas"', () => {
    expect(INDEX).toMatch(/id="visita-tab-nueva"[^>]*style="display:none"/);
    const f = cuerpo(VISITAS, 'window.openVisitaModal = function (mode) {');
    expect(f).toContain("setVisitaView('list')");
    expect(f).not.toContain("setVisitaView('form')");
  });
  it('desde la ruta, "cargar visita" abre la lista rápida buscando esa tienda', () => {
    const f = cuerpo(
      RUTAS,
      'function abrirVisitaParaTienda_real(localidad, provincia, tienda) {',
      '\n}\n'
    );
    expect(f).toContain("openQuickVisitaModal('visita')");
    expect(f).not.toContain('openVisitaModal()');
  });
  it('la lista rápida tiene un acceso a "Mis visitas"', () => {
    expect(INDEX).toMatch(/onclick="abrirMisVisitas\(\)"[^>]*>Mis visitas</);
  });
});
