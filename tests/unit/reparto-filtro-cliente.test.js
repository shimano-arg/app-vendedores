// @ts-check
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { filtroClientesReparto } from '../../src/pure/reparto-filtro-cliente.js';

const clientes = [
  { clientName: 'Cliente Norte' },
  { clientName: 'CLIENTE SUR' },
  { clientName: 'Pesca Norte' },
];
const ver = (sku, q) =>
  clientes.filter(filtroClientesReparto(sku, clientes, q)).map((c) => c.clientName);

describe('filtroClientesReparto', () => {
  it('al buscar un cliente deja solo a ese cliente', () => {
    expect(ver('SKU-A', ' cliente sur ')).toEqual(['CLIENTE SUR']);
    expect(ver('SKU-A', 'norte')).toEqual(['Cliente Norte', 'Pesca Norte']);
  });
  it('sin búsqueda, buscando el SKU o sin coincidencias muestra a todos', () => {
    expect(ver('SKU-A', '')).toHaveLength(3);
    expect(ver('SKU-A', 'sku-a')).toHaveLength(3);
    expect(ver('SKU-A', 'otro')).toHaveLength(3);
  });
});

describe('modal Reparto (index.html)', () => {
  const html = readFileSync(resolve(__dirname, '../../index.html'), 'utf8').replace(/\r\n/g, '\n');
  const i = html.indexOf('function _repartoAplicarFiltroFilas(');
  const fin = html.indexOf('\n}', i) + 2;

  const correr = (visibles) => {
    const el = () => {
      const e = {
        style: {
          cssText: '',
          d: '',
          setProperty: (_p, v, prio) => {
            e.style.d = v + '!' + prio;
          },
          removeProperty: () => {
            e.style.d = '';
          },
        },
        hijos: [],
        appendChild: (h) => e.hijos.push(h),
        remove: () => {
          e.quitado = true;
        },
      };
      return e;
    };
    const filas = visibles.map((visible) => ({ tr: el(), visible }));
    const wrap = el();
    const ctx = { document: { createElement: el, createTextNode: (t) => ({ textContent: t }) } };
    vm.createContext(ctx);
    vm.runInContext(html.slice(i, fin), ctx);
    ctx._repartoAplicarFiltroFilas(filas, wrap);
    return { filas, wrap };
  };

  it('oculta las demás filas, avisa cuántas son y permite verlas', () => {
    expect(i).toBeGreaterThan(0);
    const { filas, wrap } = correr([true, false, false]);
    expect(filas.map((f) => f.tr.style.d)).toEqual(['', 'none!important', 'none!important']);
    const [aviso] = wrap.hijos;
    expect(aviso.hijos[0].textContent).toContain('1 de 3');
    aviso.hijos[1].onclick();
    expect(filas.every((f) => f.tr.style.d === '')).toBe(true);
    expect(aviso.quitado).toBe(true);
  });

  it('sin filas ocultas no agrega el aviso', () => {
    expect(correr([true, true]).wrap.hijos).toHaveLength(0);
  });

  it('la confirmación avisa de los clientes que no se están viendo', () => {
    const apply = html.slice(
      html.indexOf('window._repartoApply = '),
      html.indexOf('function _repartoMensajeError')
    );
    expect(apply).toContain('_repartoAvisoOcultos(ingresoId)');
    const cerrar = html.slice(
      html.indexOf('window._repartoCerrarConSobrante = '),
      html.indexOf('window._repartoMarcarProcesado = ')
    );
    expect(cerrar).toContain('_repartoAvisoOcultos(ingresoId)');
  });
});
