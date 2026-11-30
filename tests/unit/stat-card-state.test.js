/**
 * stat-card-state.test.js — cobertura R11 §6 PERF-BOOT-01.
 *
 * Verifica que las stat-cards del header (Localidades / Clientes en SAP /
 * LEADS / Tiendas) diferencian visualmente los 4 estados:
 *   LOADING / READY / EMPTY / ERROR.
 *
 * El fix es presentación-only: no toca BR, no toca reglas de confirmación.
 * Lo único que previene es que el VDE lea un "0" placeholder como dato
 * confirmado mientras aún no llegó el primer server snapshot.
 */
import { describe, expect, it } from 'vitest';
import {
  applyStatCardState,
  buildStatCardView,
  classifyStatCardState,
  renderStatCard,
} from '../../src/pure/stat-card-state.js';

/**
 * Mock mínimo de un elemento DOM. Simula classList.toggle/add/remove,
 * textContent, closest() y el elemento padre `.stat-box`. Suficiente para
 * cubrir el contrato real sin necesitar jsdom.
 */
function makeBoxWithNum() {
  const classes = new Set();
  const box = {
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, force) => {
        if (force === true) classes.add(c);
        else if (force === false) classes.delete(c);
        else if (classes.has(c)) classes.delete(c);
        else classes.add(c);
      },
      contains: (c) => classes.has(c),
      _set: classes,
    },
    title: '',
  };
  const numClasses = new Set();
  const num = {
    textContent: '0',
    classList: {
      add: (c) => numClasses.add(c),
      remove: (c) => numClasses.delete(c),
      toggle: (c, force) => {
        if (force === true) numClasses.add(c);
        else if (force === false) numClasses.delete(c);
        else if (numClasses.has(c)) numClasses.delete(c);
        else numClasses.add(c);
      },
      contains: (c) => numClasses.has(c),
      _set: numClasses,
    },
    closest: (sel) => (sel === '.stat-box' ? box : null),
  };
  return { box, num };
}

describe('classifyStatCardState — state machine', () => {
  it('LOADING cuando loaded=false y no hay error', () => {
    expect(classifyStatCardState({ loaded: false })).toBe('LOADING');
    expect(classifyStatCardState({ loaded: false, value: 10 })).toBe('LOADING');
  });

  it('LOADING cuando input es null/undefined (degraded gracefully)', () => {
    expect(classifyStatCardState(null)).toBe('LOADING');
    expect(classifyStatCardState(undefined)).toBe('LOADING');
  });

  it('ERROR cuando error=true (gana sobre loaded)', () => {
    expect(classifyStatCardState({ error: true, loaded: true, value: 5 })).toBe('ERROR');
    expect(classifyStatCardState({ error: true, loaded: false })).toBe('ERROR');
  });

  it('READY cuando loaded=true y value > 0', () => {
    expect(classifyStatCardState({ loaded: true, value: 1 })).toBe('READY');
    expect(classifyStatCardState({ loaded: true, value: 42 })).toBe('READY');
  });

  it('EMPTY cuando loaded=true y value === 0 (sin resultados reales)', () => {
    expect(classifyStatCardState({ loaded: true, value: 0 })).toBe('EMPTY');
  });

  it('EMPTY cuando loaded=true y value es null/NaN/undefined', () => {
    expect(classifyStatCardState({ loaded: true, value: null })).toBe('EMPTY');
    expect(classifyStatCardState({ loaded: true, value: Number.NaN })).toBe('EMPTY');
    expect(classifyStatCardState({ loaded: true })).toBe('EMPTY');
  });
});

describe('buildStatCardView — render decisions', () => {
  it('LOADING renderea "—" + isLoading=true + tooltip "Cargando datos…"', () => {
    const v = buildStatCardView({ loaded: false });
    expect(v.state).toBe('LOADING');
    expect(v.text).toBe('—');
    expect(v.isLoading).toBe(true);
    expect(v.isError).toBe(false);
    expect(v.title).toBe('Cargando datos…');
  });

  it('ERROR renderea "—" + isError=true + tooltip "Reintentando…"', () => {
    const v = buildStatCardView({ loaded: true, error: true, value: 10 });
    expect(v.state).toBe('ERROR');
    expect(v.text).toBe('—');
    expect(v.isLoading).toBe(false);
    expect(v.isError).toBe(true);
    expect(v.title).toContain('Error');
    expect(v.title).toContain('Reintentando');
  });

  it('EMPTY renderea "0" como dato real (loaded + value=0)', () => {
    const v = buildStatCardView({ loaded: true, value: 0 });
    expect(v.state).toBe('EMPTY');
    expect(v.text).toBe('0');
    expect(v.isLoading).toBe(false);
    expect(v.isError).toBe(false);
    expect(v.title).toContain('Sin resultados');
  });

  it('READY renderea el valor numérico sin flags CSS', () => {
    const v = buildStatCardView({ loaded: true, value: 157 });
    expect(v.state).toBe('READY');
    expect(v.text).toBe('157');
    expect(v.isLoading).toBe(false);
    expect(v.isError).toBe(false);
    expect(v.title).toBeUndefined();
  });

  it('Diferencia clave: LOADING NO debe renderear "0" aunque value=0', () => {
    // Antes del fix: HTML inicializaba "0" en los DIVs. Al primer render el
    // VDE veía "0 Localidades" como confirmado. Ahora LOADING fuerza "—".
    const v = buildStatCardView({ loaded: false, value: 0 });
    expect(v.text).toBe('—');
    expect(v.text).not.toBe('0');
  });
});

describe('applyStatCardState — DOM wire', () => {
  it('agrega clase is-loading al num y al .stat-box padre cuando LOADING', () => {
    const { box, num } = makeBoxWithNum();
    applyStatCardState(num, buildStatCardView({ loaded: false }));
    expect(num.classList.contains('is-loading')).toBe(true);
    expect(box.classList.contains('is-loading')).toBe(true);
    expect(num.textContent).toBe('—');
    expect(box.title).toBe('Cargando datos…');
  });

  it('remueve is-loading cuando transiciona LOADING → READY', () => {
    const { box, num } = makeBoxWithNum();
    // Primero LOADING.
    applyStatCardState(num, buildStatCardView({ loaded: false }));
    expect(box.classList.contains('is-loading')).toBe(true);
    // Luego READY con valor 5.
    applyStatCardState(num, buildStatCardView({ loaded: true, value: 5 }));
    expect(box.classList.contains('is-loading')).toBe(false);
    expect(num.classList.contains('is-loading')).toBe(false);
    expect(num.textContent).toBe('5');
  });

  it('transiciona READY → ERROR al perderse conexión', () => {
    const { box, num } = makeBoxWithNum();
    applyStatCardState(num, buildStatCardView({ loaded: true, value: 5 }));
    applyStatCardState(num, buildStatCardView({ loaded: true, error: true, value: 5 }));
    expect(box.classList.contains('is-error')).toBe(true);
    expect(num.textContent).toBe('—');
    expect(box.title).toContain('Reintentando');
  });

  it('transiciona ERROR → READY al reconectar', () => {
    const { box, num } = makeBoxWithNum();
    applyStatCardState(num, buildStatCardView({ loaded: true, error: true }));
    expect(box.classList.contains('is-error')).toBe(true);
    applyStatCardState(num, buildStatCardView({ loaded: true, value: 10 }));
    expect(box.classList.contains('is-error')).toBe(false);
    expect(box.classList.contains('is-loading')).toBe(false);
    expect(num.textContent).toBe('10');
  });

  it('no-op con inputs inválidos (defensive)', () => {
    // No debe tirar excepción con el/view null.
    expect(() => applyStatCardState(null, { text: '5' })).not.toThrow();
    const { num } = makeBoxWithNum();
    expect(() => applyStatCardState(num, null)).not.toThrow();
  });

  it('acepta elementos sin closest() (mocks mínimos)', () => {
    const num = {
      classList: {
        _set: new Set(),
        add(c) {
          this._set.add(c);
        },
        remove(c) {
          this._set.delete(c);
        },
        toggle(c, force) {
          if (force === true) this._set.add(c);
          else if (force === false) this._set.delete(c);
        },
        contains(c) {
          return this._set.has(c);
        },
      },
      textContent: '',
    };
    expect(() => applyStatCardState(num, buildStatCardView({ loaded: false }))).not.toThrow();
    expect(num.textContent).toBe('—');
  });
});

describe('renderStatCard — convenience combined call', () => {
  it('clasifica y aplica en una llamada, devuelve la vista', () => {
    const { box, num } = makeBoxWithNum();
    const view = renderStatCard(num, { loaded: true, value: 7 });
    expect(view.state).toBe('READY');
    expect(num.textContent).toBe('7');
    expect(box.classList.contains('is-loading')).toBe(false);
  });

  it('cubre el caso completo del call-site updateStats()', () => {
    // Simula el caso real: primer render LOADING, luego llega el snapshot
    // server con _statLocVal=42, updateStats() llama renderStatCard().
    const { box, num } = makeBoxWithNum();
    // Estado HTML inicial: skeleton visible.
    box.classList.add('is-loading');
    num.textContent = '—';
    // Llega el snapshot.
    renderStatCard(num, { loaded: true, value: 42 });
    expect(num.textContent).toBe('42');
    expect(box.classList.contains('is-loading')).toBe(false);
  });
});

describe('R11 §6 contract — presentación-only (no BR)', () => {
  it('nunca modifica el value de entrada', () => {
    const input = { loaded: true, value: 10, error: false };
    const snapshot = JSON.stringify(input);
    buildStatCardView(input);
    classifyStatCardState(input);
    renderStatCard({ classList: { toggle: () => {} }, textContent: '' }, input);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it('EMPTY mantiene "0" como dato confirmado (no se oculta)', () => {
    // El fix NO esconde que value es 0 cuando ya cargó. Esa información es
    // real: el VDE merece verla con tooltip explicando el por qué.
    const v = buildStatCardView({ loaded: true, value: 0 });
    expect(v.text).toBe('0');
    expect(v.isLoading).toBe(false);
  });
});
