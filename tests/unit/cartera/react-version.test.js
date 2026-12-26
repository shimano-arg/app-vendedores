// La copia de React se guarda para siempre con su nombre: si cambia la versión
// instalada, tiene que cambiar el nombre en los tres lugares.
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { REACT_CHUNK } from '../../../build.js';

const leer = (p) => readFileSync(p, 'utf8');
const { dependencies } = JSON.parse(leer('package.json'));

describe('copia única de React', () => {
  it('el nombre lleva la versión instalada, fija, en build.js, sw.js y el selector', () => {
    expect(dependencies.react).toMatch(/^\d+\.\d+\.\d+$/);
    expect(dependencies['react-dom']).toBe(dependencies.react);
    expect(REACT_CHUNK).toBe(`react-${dependencies.react.replaceAll('.', '-')}`);
    expect(leer('sw.js')).toContain(`'./chunks/${REACT_CHUNK}.js'`);
    expect(leer('sw.js')).toContain(`'shimano-${REACT_CHUNK}'`);
    expect(leer('src/react/cartera/selector.ts')).toContain(`'${REACT_CHUNK}'`);
    expect(leer('src/react/cartera/selector.ts')).toContain(`'shimano-${REACT_CHUNK}'`);
  });

  it('las pantallas no llevan otra copia de React adentro', () => {
    expect(leer('chunks/cartera-react.js').length).toBeLessThan(30_000);
    expect(leer('chunks/cartera-react.js')).toContain('window.__react[');
  });
});

describe('sw.js', () => {
  const cargar = (guardados, tipo = 'text/javascript') => {
    const oyentes = {};
    const borrados = [];
    const pedidos = [];
    const self = {
      location: { origin: 'https://app.test', href: 'https://app.test/app/sw.js' },
      addEventListener: (n, f) => {
        oyentes[n] = f;
      },
      skipWaiting() {},
      clients: { claim() {} },
    };
    const caches = {
      keys: async () => Object.keys(guardados),
      delete: async (k) => borrados.push(k),
      match: async () => undefined,
      open: async (n) => ({
        match: async (r) => guardados[n]?.[r.url],
        put: async (r) => {
          guardados[n] = { ...guardados[n], [r.url]: 'guardado' };
        },
        addAll: async (l) => pedidos.push(...l),
      }),
    };
    const fetch = async (r) => {
      pedidos.push(r.url);
      return { status: 200, headers: new Headers({ 'content-type': tipo }), clone: () => ({}) };
    };
    runInNewContext(leer('sw.js'), { self, caches, fetch, URL, console, Promise });
    const disparar = async (nombre, extra) => {
      let espera;
      oyentes[nombre]({
        ...extra,
        waitUntil: (p) => {
          espera = p;
        },
        respondWith: (p) => {
          espera = p;
        },
      });
      return espera;
    };
    return { disparar, borrados, pedidos };
  };
  const url = `https://app.test/app/chunks/${REACT_CHUNK}.js`;
  const request = { method: 'GET', url };

  it('al instalar no baja React', async () => {
    const { disparar, pedidos } = cargar({});
    await disparar('install');
    expect(pedidos.length).toBeGreaterThan(10);
    expect(pedidos.join()).not.toMatch(/react-\d/);
  });

  it('una versión nueva de la app conserva React y borra el resto', async () => {
    const { disparar, borrados } = cargar({
      'shimano-static-v1': {},
      [`shimano-${REACT_CHUNK}`]: {},
    });
    await disparar('activate');
    expect(borrados).toEqual(['shimano-static-v1']);
  });

  it('React se baja una vez y después sale de la copia, sin volver a la red', async () => {
    const { disparar, pedidos } = cargar({});
    await disparar('fetch', { request });
    await disparar('fetch', { request });
    expect(pedidos).toEqual([url]);
  });

  it('una respuesta que no es JavaScript no se guarda', async () => {
    const { disparar, pedidos } = cargar({}, 'text/html');
    await disparar('fetch', { request });
    await disparar('fetch', { request });
    expect(pedidos).toEqual([url, url]);
  });
});
