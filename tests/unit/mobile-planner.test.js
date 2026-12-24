// Planner y stock en el celular.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { etapaVisible, prepararPlanner } from '../../src/domains/mobile-planner.js';

const HTML = readFileSync('index.html', 'utf8');
const CSS = readFileSync('styles/mobile.css', 'utf8');

describe('etapaVisible', () => {
  const etapas = [
    { clave: 'lista_espera', cantidad: 0 },
    { clave: 'oferta', cantidad: 2 },
    { clave: 'cobrado', cantidad: 5 },
  ];

  it('sin elección muestra la primera etapa con pedidos', () => {
    expect(etapaVisible(etapas, '')).toBe('oferta');
  });

  it('respeta la etapa elegida aunque quede vacía', () => {
    expect(etapaVisible(etapas, 'lista_espera')).toBe('lista_espera');
  });

  it('si no hay pedidos muestra la primera, y sin columnas no falla', () => {
    expect(etapaVisible([{ clave: 'oferta', cantidad: 0 }], '')).toBe('oferta');
    expect(etapaVisible([], 'oferta')).toBe('');
  });
});

describe('enganches con el index', () => {
  it('solo oculta columnas cuando existe la barra de etapas', () => {
    expect(CSS).toContain('.m-etapas ~ .planner-kanban .planner-col:not(.m-visible)');
  });

  it('el detalle de una etapa usa los pedidos que muestra el tablero', () => {
    expect(HTML).toContain('window.byCol = byCol;');
  });

  it('consultar stock muestra la cantidad en el celular', () => {
    expect(HTML).toContain('window.mvStock(p.code, stockRaw)');
  });
});

describe('las etapas se pintan solo en el celular', () => {
  afterEach(() => vi.unstubAllGlobals());

  function preparar(matches) {
    const buscar = vi.fn(() => null);
    const tablero = vi.fn();
    const ventana = { renderPlannerKanban: tablero };
    let alCambiar;
    const movil = { matches, addEventListener: (_tipo, f) => (alCambiar = f) };
    vi.stubGlobal('window', ventana);
    vi.stubGlobal('document', { getElementById: buscar });
    prepararPlanner(movil);
    const pintadas = () => buscar.mock.calls.filter(([id]) => id === 'planner-kanban-root').length;
    return { ventana, tablero, movil, pintadas, girar: () => alCambiar() };
  }

  it('en computadora dibuja el tablero y no pinta etapas', () => {
    const p = preparar(false);
    p.ventana.renderPlannerKanban();
    expect(p.tablero).toHaveBeenCalledOnce();
    expect(p.pintadas()).toBe(0);
  });

  it('en celular las pinta después de cada dibujo', () => {
    const p = preparar(true);
    p.ventana.renderPlannerKanban();
    expect(p.tablero).toHaveBeenCalledOnce();
    expect(p.pintadas()).toBe(1);
  });

  it('al pasar a pantalla angosta las pinta; a ancha, no', () => {
    const p = preparar(false);
    p.movil.matches = true;
    p.girar();
    expect(p.pintadas()).toBe(1);
    p.movil.matches = false;
    p.girar();
    expect(p.pintadas()).toBe(1);
  });
});
