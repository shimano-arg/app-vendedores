// Pedido en espera: el buscador no se cierra al elegir la cantidad y la tabla
// no salta al principio al cambiar las unidades de un producto.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const html = readFileSync(resolve(__dirname, '../../index.html'), 'utf8').replace(/\r\n/g, '\n');

describe('buscador del pedido en espera', () => {
  const desde = html.indexOf('window.waitlistHideAddDropdown = function');
  const codigo = html.slice(desde, html.indexOf('window.waitlistAddProduct = async', desde));

  function armar() {
    const oyentes = {};
    const dd = { style: { display: '' } };
    const adentro = {};
    const caja = { contains: (x) => x === adentro };
    const input = { parentElement: caja };
    const document = {
      getElementById: (id) => ({ 'wcard-add-dropdown': dd, 'wcard-add-input': input })[id],
      addEventListener: (tipo, fn) => {
        oyentes[tipo] = fn;
      },
    };
    const w = {};
    const conCierre = codigo.replace(
      'window.waitlistHide',
      'const waitlistHideAddDropdown = window.waitlistHide'
    );
    new Function('window', 'document', conCierre)(w, document);
    return { dd, oyentes, adentro };
  }

  it('perder el foco del texto ya no lo cierra', () => {
    const input = html.match(/<input id="wcard-add-input"[^>]*>/)[0];
    expect(input).not.toContain('onblur');
  });

  it('tocar +, − o la cantidad lo deja abierto; tocar afuera lo cierra', () => {
    const { dd, oyentes, adentro } = armar();
    oyentes.pointerdown({ target: adentro });
    expect(dd.style.display).toBe('');
    oyentes.pointerdown({ target: {} });
    expect(dd.style.display).toBe('none');
  });

  it('salir con Tab o apretar Escape lo cierra; pasar a la cantidad no', () => {
    const { dd, oyentes, adentro } = armar();
    oyentes.focusin({ target: adentro });
    expect(dd.style.display).toBe('');
    oyentes.focusin({ target: {} });
    expect(dd.style.display).toBe('none');
    dd.style.display = '';
    const ev = { key: 'Escape', target: adentro, stopPropagation: vi.fn() };
    oyentes.keydown(ev);
    expect(dd.style.display).toBe('none');
  });

  it('Enter en la cantidad agrega el producto', () => {
    expect(html).toMatch(/inpN\.onkeydown = \(ev\) => \{[^}]*'Enter'[^}]*btnAdd\.click\(\)/);
  });
});

describe('posición de la tabla al cambiar unidades', () => {
  it('guarda la posición antes de vaciar la tabla y la repone', () => {
    const f = html.slice(html.indexOf('function _renderWaitlistCard(){'));
    const guarda = f.indexOf('const _posTabla = _tabla.scrollTop;');
    const vacia = f.indexOf('while (tbody.firstChild) tbody.removeChild(tbody.firstChild);');
    const repone = f.indexOf('_tabla.scrollTop = _posTabla;');
    expect(guarda).toBeGreaterThan(0);
    expect(guarda).toBeLessThan(vacia);
    expect(repone).toBeGreaterThan(vacia);
  });
});
