// Quién abre: la pantalla nueva o la vieja, y la vuelta atrás.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DOC = { snapshotDate: '2999-01-01', snapshotAt: '2999-01-01T07:00:00Z', clientes: [] };
let app;

/** Lo mínimo del navegador que usa el selector. */
async function preparar({
  flags,
  rol = 'vendedor',
  guardado = true,
  chunk,
  cache,
  abiertaHace = 0,
} = {}) {
  vi.resetModules();
  const cajas = { hijos: ['viejo-1', 'viejo-2'] };
  const clases = new Set(['open']);
  const caja = {
    get childNodes() {
      return cajas.hijos;
    },
    parentElement: { classList: { remove: (c) => clases.delete(c) } },
    replaceChildren: (f) => {
      cajas.hijos = f.nodos;
    },
  };
  app = {
    cajas,
    clases,
    flags,
    servidor: flags,
    vieja: vi.fn(),
    sentry: vi.fn(),
    fetch: vi.fn(async () => ({})),
    pantalla: { mostrar: vi.fn(), sacar: vi.fn() },
    leidos: [],
    uid: 'u1',
    borrarCache: vi.fn(async () => true),
  };
  vi.stubGlobal('document', {
    createDocumentFragment: () => ({
      nodos: [],
      append(...n) {
        this.nodos = n;
        cajas.hijos = [];
      },
    }),
  });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} });
  vi.stubGlobal('caches', {
    open: async () => ({ match: async () => (guardado ? {} : undefined) }),
    delete: app.borrarCache,
  });
  vi.stubGlobal('performance', { timeOrigin: Date.now() - abiertaHace });
  vi.stubGlobal('fetch', app.fetch);
  vi.stubGlobal('window', {
    userRole: rol,
    assignedVendor: 'PACHI',
    firebase: { auth: () => ({ currentUser: { uid: app.uid } }) },
    Sentry: { captureException: app.sentry },
    loadChunk:
      chunk ??
      (async () => {
        window.__carteraReact = app.pantalla;
      }),
    fbDb: {
      doc: () => ({
        get:
          cache ??
          (async (o) => {
            const valor = o?.source === 'server' ? app.servidor : app.flags;
            if (valor instanceof Error) throw valor;
            return { data: () => valor };
          }),
      }),
      collection: () => ({
        get: async () => ({ docs: [] }),
        doc: (id) => ({
          get: async () => {
            app.leidos.push(id);
            return { exists: true, data: () => DOC };
          },
        }),
      }),
    },
  });
  const { abrirCarteraReact, reiniciarCarteraReact } = await import(
    '../../../src/react/cartera/selector'
  );
  app.reiniciar = reiniciarCarteraReact;
  app.abrir = () => abrirCarteraReact({ querySelector: () => caja }, app.vieja);
  return app;
}
const props = () => app.pantalla.mostrar.mock.lastCall[1];

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('qué pantalla abre', () => {
  it.each([
    [undefined],
    [{}],
    [{ cartera_react_enabled: false }],
    [{ cartera_react_enabled: 'true' }],
    [{ cartera_react_enabled: ['otro'] }],
  ])('%j: la vieja, sin tocar el modal ni bajar React', async (flags) => {
    await preparar({ flags });
    await app.abrir();
    expect(app.vieja).toHaveBeenCalledTimes(1);
    expect(app.cajas.hijos).toEqual(['viejo-1', 'viejo-2']);
    expect(app.fetch).not.toHaveBeenCalled();
    expect(app.leidos).toEqual([]);
  });

  it.each([[true], [['u1']]])('%j: la nueva', async (valor) => {
    await preparar({ flags: { cartera_react_enabled: valor } });
    await app.abrir();
    expect(app.vieja).not.toHaveBeenCalled();
    expect(app.pantalla.mostrar).toHaveBeenCalledTimes(1);
    expect(app.cajas.hijos).toEqual([]);
    expect(props().propio).toBe('PACHI');
  });

  it('solo un vendedor queda atado a su cartera', async () => {
    await preparar({ flags: { cartera_react_enabled: true }, rol: 'interno' });
    await app.abrir();
    expect(props().propio).toBeUndefined();
  });

  it('sin React guardado abre la vieja y lo baja para la próxima', async () => {
    await preparar({ flags: { cartera_react_enabled: true }, guardado: false });
    await app.abrir();
    await app.abrir();
    expect(app.vieja).toHaveBeenCalledTimes(2);
    expect(app.pantalla.mostrar).not.toHaveBeenCalled();
    expect(app.fetch.mock.calls).toEqual([['./chunks/react-19-3-1.js']]);
  });

  it('si no se pueden leer los interruptores, no espera más de 2 segundos', async () => {
    await preparar({ cache: () => new Promise(() => {}) });
    const p = app.abrir();
    await vi.advanceTimersByTimeAsync(2000);
    await p;
    expect(app.vieja).toHaveBeenCalledTimes(1);
  });
});

describe('vuelta a la vieja', () => {
  const flags = { cartera_react_enabled: true };

  it.each([
    ['no baja', async () => Promise.reject(new Error('loadChunk: PACHI'))],
    ['baja pero no arranca', async () => {}],
    ['se cuelga', () => new Promise(() => {})],
  ])('si el archivo %s', async (_, chunk) => {
    await preparar({ flags, chunk });
    const p = app.abrir();
    await vi.advanceTimersByTimeAsync(6000);
    await p;
    expect(app.vieja).toHaveBeenCalledTimes(1);
    expect(app.cajas.hijos).toEqual(['viejo-1', 'viejo-2']);
    expect(app.sentry).toHaveBeenCalledTimes(1);
    expect(app.borrarCache).toHaveBeenCalledWith('shimano-react-19-3-1');
  });

  it('si fallan los datos: repone los nodos ANTES de abrir la vieja, con el mismo vendedor', async () => {
    await preparar({ flags });
    await app.abrir();
    app.vieja.mockImplementation(() => {
      expect(app.pantalla.sacar).toHaveBeenCalledTimes(1);
      expect(app.cajas.hijos).toEqual(['viejo-1', 'viejo-2']);
    });
    const e = Object.assign(new Error('falló PACHI Cliente Inventado'), { code: 'unavailable' });
    props().onFalla(e, 'PACHI');
    expect(app.vieja).toHaveBeenCalledWith('PACHI');
    // A Sentry no llegan nombres.
    expect(
      JSON.stringify([app.sentry.mock.calls, app.sentry.mock.calls[0][0].message])
    ).not.toMatch(/PACHI|Cliente/);
    expect(app.sentry.mock.calls[0][0].message).toBe('cartera-react: unavailable');
    // Y no vuelve a la nueva hasta recargar.
    await app.abrir();
    expect(app.pantalla.mostrar).toHaveBeenCalledTimes(1);
  });

  it('si se rompe al dibujar, o Sentry mismo falla, igual abre la vieja', async () => {
    await preparar({ flags });
    app.sentry.mockImplementation(() => {
      throw new Error('sentry');
    });
    await app.abrir();
    props().onRotura(new TypeError('x'));
    vi.runAllTimers();
    expect(app.vieja).toHaveBeenCalledTimes(1);
  });

  it('apagada con la app abierta: vuelve al reabrir, y no relee en cada apertura', async () => {
    await preparar({ flags });
    await app.abrir();
    app.servidor = { cartera_react_enabled: false };
    await app.abrir();
    await vi.advanceTimersByTimeAsync(0);
    expect(app.vieja).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await app.abrir();
    await vi.advanceTimersByTimeAsync(0);
    expect(app.vieja).toHaveBeenCalledTimes(1);
    expect(app.cajas.hijos).toEqual(['viejo-1', 'viejo-2']);
    expect(app.sentry).not.toHaveBeenCalled();
  });
});

describe('apagado con la app abierta hace rato', () => {
  const hora = 60 * 60_000;
  it('la primera apertura no confía en la copia local', async () => {
    await preparar({ flags: { cartera_react_enabled: true }, abiertaHace: hora });
    app.servidor = { cartera_react_enabled: false };
    await app.abrir();
    expect(app.vieja).toHaveBeenCalledTimes(1);
    expect(app.pantalla.mostrar).not.toHaveBeenCalled();
  });

  it('si no se pudo releer, se intenta de nuevo en la apertura siguiente', async () => {
    await preparar({ flags: { cartera_react_enabled: true } });
    await app.abrir();
    await vi.advanceTimersByTimeAsync(hora);
    app.servidor = new Error('sin señal');
    await app.abrir();
    await vi.advanceTimersByTimeAsync(0);
    expect(app.vieja).not.toHaveBeenCalled();
    app.servidor = {};
    await app.abrir();
    await vi.advanceTimersByTimeAsync(0);
    expect(app.vieja).toHaveBeenCalledTimes(1);
  });
});

describe('cambio de sesión', () => {
  it('empieza de cero: pantalla, datos y permisos', async () => {
    await preparar({ flags: { cartera_react_enabled: ['u1', 'u2'] }, rol: 'admin' });
    await app.abrir();
    const anterior = props();
    app.uid = 'u2';
    window.userRole = 'vendedor';
    app.reiniciar();
    expect(app.pantalla.sacar).toHaveBeenCalledTimes(1);
    expect(app.cajas.hijos).toEqual(['viejo-1', 'viejo-2']);
    await app.abrir();
    expect(props().propio).toBe('PACHI');
    expect(props().datos).not.toBe(anterior.datos);
    // Una falla atrasada del anterior no toca la pantalla del nuevo.
    anterior.onFalla(new Error('x'), 'OTRO');
    expect(app.vieja).not.toHaveBeenCalled();
  });

  it('si no está en la lista, le abre la vieja', async () => {
    await preparar({ flags: { cartera_react_enabled: ['u1'] } });
    await app.abrir();
    app.uid = 'u2';
    app.reiniciar();
    await app.abrir();
    expect(app.vieja).toHaveBeenCalledTimes(1);
    expect(app.pantalla.mostrar).toHaveBeenCalledTimes(1);
  });

  it('si cambia mientras baja la pantalla, no la monta', async () => {
    let bajar;
    await preparar({
      flags: { cartera_react_enabled: true },
      chunk: () =>
        new Promise((r) => {
          bajar = r;
        }),
    });
    const p = app.abrir();
    await vi.advanceTimersByTimeAsync(0);
    app.reiniciar();
    window.__carteraReact = app.pantalla;
    bajar();
    await vi.advanceTimersByTimeAsync(6000);
    await p;
    expect(app.pantalla.mostrar).not.toHaveBeenCalled();
    expect(app.vieja).not.toHaveBeenCalled();
  });
});

describe('aperturas seguidas', () => {
  it('dos toques rápidos montan una sola vez', async () => {
    await preparar({ flags: { cartera_react_enabled: true } });
    await Promise.all([app.abrir(), app.abrir()]);
    expect(app.pantalla.mostrar).toHaveBeenCalledTimes(1);
  });

  it('cerrar y reabrir reusa la pantalla y avisa que es otra apertura', async () => {
    await preparar({ flags: { cartera_react_enabled: true } });
    await app.abrir();
    const primera = props().apertura;
    props().onCerrar();
    expect(app.clases.has('open')).toBe(false);
    await app.abrir();
    expect(props().apertura).toBe(primera + 1);
  });
});
