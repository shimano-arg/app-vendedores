// Pedido de Mariano (2026-12-22): al filtrar provincia o localidad, el mapa
// deja pintado solo eso. Los pines de clientes con alta en SAP solo miraban
// la zona y seguían mostrando las demás provincias.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const html = readFileSync('index.html', 'utf8');

function fuente(firma) {
  const a = html.indexOf(firma);
  expect(a, firma).toBeGreaterThan(-1);
  return html.slice(a, html.indexOf('\n}\n', a) + 2);
}

const normName = (s) =>
  s == null
    ? ''
    : String(s)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
        .toUpperCase();

function filtro(prov, loc) {
  return new Function(
    'normName',
    'currentProvince',
    'currentLocality',
    `${fuente('function _altaEnFiltroUbicacion(')}; return _altaEnFiltroUbicacion;`
  )(normName, prov, loc);
}

describe('pines de altas SAP respetan provincia y localidad', () => {
  it('sin filtro: pasan todos', () => {
    expect(filtro('ALL', 'ALL')({ provincia: 'Tucumán', localidad: 'X' })).toBe(true);
  });
  it('provincia filtrada: solo esa (sin importar acentos ni mayúsculas)', () => {
    const f = filtro('CATAMARCA', 'ALL');
    expect(f({ provincia: 'Catamarca', localidad: 'A' })).toBe(true);
    expect(f({ provincia: 'Tucumán', localidad: 'A' })).toBe(false);
    expect(f({ provincia: '', localidad: 'A' })).toBe(false);
  });
  it('localidad filtrada: usa la localidad final si está cargada', () => {
    const f = filtro('CORDOBA', 'Villa María');
    expect(f({ provincia: 'Córdoba', localidad: 'VILLA MARIA' })).toBe(true);
    expect(f({ provincia: 'Córdoba', localidadFinal: 'Villa Maria', localidad: 'Otra' })).toBe(
      true
    );
    expect(f({ provincia: 'Córdoba', localidad: 'Río Cuarto' })).toBe(false);
  });
  it('drawSapAltaPins aplica el filtro antes de calcular la posición', () => {
    const src = fuente('function drawSapAltaPins(){');
    const usa = src.indexOf('_altaEnFiltroUbicacion(a)');
    expect(usa).toBeGreaterThan(-1);
    expect(usa).toBeLessThan(src.indexOf('getLocalityCentroid('));
  });
});
