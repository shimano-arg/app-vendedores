// Base de la versión para celular: Inicio, barra inferior y accesos.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ACCESOS } from '../../src/domains/mobile-shell.js';

const HTML = readFileSync('index.html', 'utf8');
const SHELL = readFileSync('src/domains/mobile-shell.js', 'utf8');
const CSS = readFileSync('styles/mobile.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** El selector de cada origen es un #id, una clase o un atributo. */
const existe = (sel) => {
  const ultimo = sel.split(' ').pop();
  if (ultimo.startsWith('#')) return HTML.includes(`id="${ultimo.slice(1)}"`);
  if (ultimo.startsWith('.')) return new RegExp(`class="[^"]*${ultimo.slice(1)}`).test(HTML);
  return HTML.includes(ultimo.slice(1, -1));
};

describe('accesos del celular', () => {
  it.each(Object.entries(ACCESOS))('%s apunta a algo que existe', (_id, a) => {
    expect(a.origen || a.accion).toBeTruthy();
    if (a.origen) expect(existe(a.origen)).toBe(true);
    if (a.contador) expect(existe(a.contador)).toBe(true);
    if (a.accion) expect(a.accion.startsWith('mv') ? SHELL : HTML).toContain(a.accion);
  });

  it('las secciones con permiso dependen de su botón original', () => {
    const conPermiso = ['planner', 'cartera', 'backorder', 'asignado', 'dashboard', 'master'];
    conPermiso.push('usuarios', 'sap', 'targets', 'panel', 'deposito', 'notificaciones');
    for (const id of conPermiso) expect(ACCESOS[id].origen, id).toBeTruthy();
  });
});

describe('mobile.css', () => {
  it('se carga última, se guarda en caché y se publica', () => {
    expect(HTML.indexOf('href="./styles/mobile.css"')).toBeGreaterThan(
      HTML.indexOf('href="./styles/apple-global.css"')
    );
    expect(readFileSync('sw.js', 'utf8')).toContain("'./styles/mobile.css'");
    expect(readFileSync('scripts/pages/build-pages-site.mjs', 'utf8')).toContain(
      "'styles/mobile.css'"
    );
  });

  it('no cambia nada en computadora', () => {
    const antes = CSS.slice(0, CSS.indexOf('@media')).trim();
    expect(antes).toBe('#m-shell, .m-solo { display: none; }');
    expect(CSS.match(/@media[^{]*/g).map((m) => m.trim())).toEqual([
      '@media (max-width: 768px)',
      '@media (prefers-reduced-motion: reduce)',
    ]);
  });

  it('no oculta los contenedores donde viven las ventanas', () => {
    const ocultos = [...CSS.matchAll(/([^{}]+)\{[^{}]*display: none[^{}]*\}/g)].map((m) =>
      m[1].trim()
    );
    for (const sel of ocultos) expect(sel).not.toMatch(/\.(main-container|sidebar)$/);
  });
});
