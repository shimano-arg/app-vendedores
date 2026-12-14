// Planner y stock en el celular.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { etapaVisible } from '../../src/domains/mobile-planner.js';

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
