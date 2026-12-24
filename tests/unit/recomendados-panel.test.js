import { afterEach, describe, expect, it, vi } from 'vitest';
import { activarPanelRecomendados, opcionActual } from '../../src/domains/recomendados-panel.js';

const VENDEDORES = [{ key: 'ANA', label: 'Ana <b>' }];

/** Base falsa: guarda cada escritura en orden. */
function armar(docs, falla) {
  const sel = { innerHTML: '', value: '', disabled: true, onchange: null };
  vi.stubGlobal('document', { getElementById: () => sel });
  const alert = vi.fn();
  vi.stubGlobal('window', { alert });
  const escrituras = [];
  const db = {
    doc: (ruta) => ({
      get: async () => ({ data: () => docs[ruta] }),
      set: async (datos, opciones) => {
        if (falla === ruta) throw Object.assign(new Error('x'), { code: 'permission-denied' });
        escrituras.push([ruta, datos, opciones]);
      },
    }),
  };
  return {
    sel,
    escrituras,
    alert,
    listo: activarPanelRecomendados({ db, vendedores: VENDEDORES }),
  };
}
const FLAGS = 'app_config/feature_flags';
const CONFIG = 'app_config/recomendados_config';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('quién ve Pedidos recomendados, desde el Panel', () => {
  it('lee el estado guardado', () => {
    expect(opcionActual(undefined, undefined)).toBe('apagada');
    expect(opcionActual({}, { pilotos: ['ANA'] })).toBe('apagada');
    expect(opcionActual({ pedidos_recomendados_enabled: true }, {})).toBe('direccion');
    expect(opcionActual({ pedidos_recomendados_enabled: true }, { pilotos: ['*'] })).toBe('solo:*');
  });

  it('al prender una prueba guarda primero la lista y después el interruptor', async () => {
    const t = armar({});
    await t.listo;
    expect(t.sel.value).toBe('apagada');
    expect(t.sel.innerHTML).toContain('Ana &lt;b&gt;');
    t.sel.value = 'solo:ANA';
    await t.sel.onchange();
    expect(t.escrituras).toEqual([
      [CONFIG, { pilotos: ['ANA'] }, { merge: true }],
      [FLAGS, { pedidos_recomendados_enabled: true }, { merge: true }],
    ]);
  });

  it('al apagar toca solo el interruptor y no pierde la lista', async () => {
    const t = armar({
      [FLAGS]: { pedidos_recomendados_enabled: true },
      [CONFIG]: { pilotos: ['ANA'] },
    });
    await t.listo;
    t.sel.value = 'apagada';
    await t.sel.onchange();
    expect(t.escrituras).toEqual([
      [FLAGS, { pedidos_recomendados_enabled: false }, { merge: true }],
    ]);
  });

  it('muestra una lista de varios cargada a mano', async () => {
    const t = armar({
      [FLAGS]: { pedidos_recomendados_enabled: true },
      [CONFIG]: { pilotos: ['ANA', 'BETO'] },
    });
    await t.listo;
    expect(t.sel.value).toBe('solo:ANA,BETO');
    expect(t.sel.innerHTML).toContain('Prueba: ANA,BETO');
  });

  it('si no se puede guardar, avisa y vuelve al valor anterior', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = armar({}, CONFIG);
    await t.listo;
    t.sel.value = 'solo:*';
    await t.sel.onchange();
    expect(t.escrituras).toEqual([]);
    expect(t.alert).toHaveBeenCalledOnce();
    expect(t.sel.value).toBe('apagada');
  });
});
