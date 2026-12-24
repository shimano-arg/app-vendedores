// Accesos del vendedor en el celular. La revisión visual se hace en Chrome.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const html = readFileSync('index.html', 'utf8');
const css = readFileSync('styles/mobile.css', 'utf8');
const capa = css
  .slice(css.indexOf('/* ===== Vendedor'), css.indexOf('@keyframes m-sube'))
  .replace(/\/\*[\s\S]*?\*\//g, '');

describe('vendedor en el celular', () => {
  it('la clase excluye a los demás roles y al perfil restringido', () => {
    expect(html).toContain(
      "document.body.classList.toggle('m-vde', userRole === 'vendedor' && !_isPachi1543)"
    );
  });

  it('muestra Dashboard, Backorder y Stock asignado; oculta Ventas', () => {
    expect(capa).toMatch(
      /:is\(#dashboard-btn, #backorders-btn, #asignacion-backorder-btn\) \{ display: inline-flex !important; \}/
    );
    expect(capa).toContain('#dashboard-ventas-btn');
  });

  it('oculta Config, sincronizar, crear pedido, generar y eliminar', () => {
    for (const s of [
      'button[data-planner-sub]',
      '#planner-sync-manual-btn',
      '#btn-crear-pedido-st',
      '#btn-generar-backorder',
      "button[onclick*='delete']",
      "button[onclick*='_adjustAsigQty']:not([data-adj-bo])",
    ]) {
      expect(capa).toContain(s);
    }
  });

  it('cada regla de la capa depende de m-vde', () => {
    const selectores = [...capa.matchAll(/^\s*([^\s/*@}][^{]*)\{/gm)].map((m) => m[1]);
    expect(selectores.length).toBeGreaterThan(3);
    for (const s of selectores) expect(s).toMatch(/^body\.m-vde /);
  });

  it('solo las líneas en backorder habilitan +/−, y van por el servidor', () => {
    expect(html).toContain("!_isAsigMode && _pedForAdj.state === 'BO' ? ' data-adj-bo' : ''");
    const f = html.slice(html.indexOf('window._adjustAsigQty = async function'));
    expect(f.slice(0, 900)).toMatch(/_esVendedorMovil\(\)[\s\S]*_ajustarBackorderVendedor\(/);
    const a = html.slice(html.indexOf('async function _ajustarBackorderVendedor'));
    const cuerpo = a.slice(0, a.indexOf('\n}\n'));
    expect(cuerpo).toContain("httpsCallable('adjustBackorderCF')");
    expect(cuerpo).not.toContain('fbDb');
  });
});
