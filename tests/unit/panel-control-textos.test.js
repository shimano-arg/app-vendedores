// @ts-nocheck
import { describe, expect, it } from 'vitest';
import {
  actividadDeLaGente,
  estadoGeneral,
  filasDelSistema,
  nombreDeCorreo,
} from '../../src/domains/panel-control-textos.js';

const AHORA = Date.parse('2026-12-22T19:30:00Z');
const hace = (min) => new Date(AHORA - min * 60000).toISOString();
const ts = (iso) => ({ toDate: () => new Date(iso) });
const op = (iso, extra) => ({ timestamp: ts(iso), userEmail: 'ana.perez@ejemplo.test', ...extra });

describe('actividadDeLaGente', () => {
  it('oculta lo automático y lo técnico, aunque tenga usuario', () => {
    const r = actividadDeLaGente([
      { type: 'stock_sync_run', timestamp: ts('2026-12-22T19:29:00Z') },
      op('2026-12-22T19:28:00Z', { type: 'stock_live_fetched' }),
      op('2026-12-22T19:27:00Z', { type: 'commit_phase_timers', outcome: 'ok' }),
    ]);
    expect(r).toEqual([]);
  });

  it('muestra quién borró una orden en espera', () => {
    const [f] = actividadDeLaGente([
      op('2026-12-22T19:10:00Z', {
        action: 'borrar_orden_espera',
        entityType: 'revision_waitlist/w1',
        entityName: 'Cliente Uno',
      }),
    ]);
    expect(f.texto).toBe('borró una orden de la lista de espera de Cliente Uno');
  });

  it('cuenta la acción en palabras, con hora de Argentina y nombre', () => {
    const [f] = actividadDeLaGente([
      op('2026-12-22T19:10:00Z', {
        action: 'enviar_borrador_a_lista_espera',
        entityType: 'pedido',
        entityName: 'Cliente Uno',
      }),
    ]);
    expect(f).toMatchObject({
      hora: '16:10',
      dia: '22/12',
      quien: 'Ana Perez',
      texto: 'mandó a la lista de espera un borrador de Cliente Uno',
      problema: false,
    });
  });

  it('un pedido confirmado muestra el cliente si se conoce', () => {
    const ops = [
      op('2026-12-22T19:10:00Z', { type: 'commit_pedido_memory', pedidoId: 'p1', cardCode: 'C1' }),
      op('2026-12-22T18:10:00Z', { type: 'commit_pedido_memory', pedidoId: 'p2', cardCode: 'C2' }),
    ];
    const r = actividadDeLaGente(ops, { p1: 'Cliente Uno' });
    expect(r.map((x) => x.texto)).toEqual([
      'confirmó un pedido de Cliente Uno',
      'confirmó un pedido',
    ]);
  });

  it('la pregunta de backorder no es un problema; otro rechazo sí', () => {
    const r = actividadDeLaGente([
      op('2026-12-22T19:10:00Z', {
        type: 'commit_pedido_rejected',
        errorCode: 'BO_DECISION_REQUIRED',
      }),
      op('2026-12-22T19:05:00Z', {
        type: 'commit_pedido_rejected',
        errorCode: 'STOCK_INSUFFICIENT',
        errMessage: 'No alcanza el stock.',
      }),
    ]);
    expect(r[0].problema).toBe(false);
    expect(r[0].texto).toContain('decidir');
    expect(r[1].problema).toBe(true);
    expect(r[1].texto).toBe('no pudo confirmar un pedido: No alcanza el stock.');
  });

  it('un guardado que falló dice qué y por qué, sin inglés, y junta los repetidos', () => {
    const f = { type: 'client_write_failed', collection: 'pedidos', errCode: 'permission-denied' };
    const r = actividadDeLaGente([
      op('2026-12-22T11:40:31Z', f),
      op('2026-12-22T11:40:21Z', f),
      op('2026-12-22T11:40:17Z', f),
    ]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({
      veces: 3,
      problema: true,
      texto: 'no pudo guardar un cambio en un pedido: no tiene permiso',
    });
  });

  it('el backorder de una orden se lee como orden, no como cliente', () => {
    const [f] = actividadDeLaGente([
      op('2026-12-22T11:40:00Z', { action: 'backorder_carga', entityName: 'ORDEN 1234' }),
    ]);
    expect(f.texto).toBe('decidió qué hacer con el backorder de la orden 1234');
  });

  it('las acciones de quien mira el panel dicen "Vos"', () => {
    const o = op('2026-12-22T11:40:00Z', { action: 'visit_quick_create' });
    expect(actividadDeLaGente([o], {}, 'Ana.Perez@ejemplo.test')[0].quien).toBe('Vos:');
  });

  it('una acción que no conoce se muestra legible, no se pierde', () => {
    const [f] = actividadDeLaGente([op('2026-12-22T11:40:00Z', { action: 'otra_cosa_nueva' })]);
    expect(f.texto).toBe('otra cosa nueva');
  });

  it('ordena de lo más nuevo a lo más viejo y tolera datos incompletos', () => {
    const r = actividadDeLaGente([
      { action: 'visit_quick_create', timestamp: null },
      op('2026-12-22T10:00:00Z', { action: 'visit_quick_create', entityName: 'B' }),
      op('2026-12-22T12:00:00Z', { action: 'visit_quick_create', entityName: 'A' }),
    ]);
    expect(r.map((x) => x.texto)).toEqual(['cargó una visita a A', 'cargó una visita a B']);
    expect(actividadDeLaGente(null)).toEqual([]);
  });
});

describe('nombreDeCorreo', () => {
  it('saca un nombre legible', () => {
    expect(nombreDeCorreo('ana.perez@ejemplo.test')).toBe('Ana Perez');
    expect(nombreDeCorreo('')).toBe('Alguien');
  });
});

describe('filasDelSistema', () => {
  const bien = {
    ahoraMs: AHORA,
    sap: { status: 'ok', latencyMs: 1055, lastCheckAt: hace(3) },
    stockIso: hace(4),
    errores: { status: 'ok', totalUnresolved: 0, byLevel: {}, syncedAt: hace(10) },
    facturasIso: hace(10),
    sincronizaciones: { total: 34, conProblemas: [] },
  };
  const fila = (r, clave) => r.find((x) => x.clave === clave);

  it('todo bien: verde y sin consejos', () => {
    const r = filasDelSistema(bien);
    expect(r.map((x) => x.color)).toEqual(['green', 'green', 'green', 'green', 'green']);
    expect(estadoGeneral(r)).toEqual({ color: 'green', texto: 'Todo funciona bien' });
    expect(fila(r, 'sap').texto).toBe('Responde bien');
    expect(fila(r, 'stock').texto).toBe('Actualizado hace 4 min');
    expect(r.every((x) => !x.consejo)).toBe(true);
  });

  it('SAP caído: rojo, con qué significa', () => {
    const r = filasDelSistema({
      ...bien,
      sap: { status: 'error', consecutiveFailures: 4, lastCheckAt: hace(2) },
    });
    expect(fila(r, 'sap').color).toBe('red');
    expect(fila(r, 'sap').consejo).toContain('pedidos');
    expect(estadoGeneral(r)).toEqual({ color: 'red', texto: 'Hay 1 cosa para revisar' });
  });

  it('una revisión de SAP vieja no se da por buena', () => {
    const r = filasDelSistema({
      ...bien,
      sap: { status: 'ok', latencyMs: 900, lastCheckAt: hace(300) },
    });
    expect(fila(r, 'sap').color).not.toBe('green');
  });

  it('errores: si el control de errores no anda, no dice "ninguno"', () => {
    const r = filasDelSistema({ ...bien, errores: { status: 'error', syncedAt: hace(10) } });
    expect(fila(r, 'errores').color).toBe('yellow');
    expect(fila(r, 'errores').texto).not.toContain('Ninguno');
  });

  it('nombra las sincronizaciones con problemas', () => {
    const r = filasDelSistema({
      ...bien,
      sincronizaciones: { total: 34, conProblemas: ['Cobros'] },
    });
    expect(fila(r, 'sincronizaciones')).toMatchObject({ color: 'red' });
    expect(fila(r, 'sincronizaciones').texto).toContain('Cobros');
  });

  it('una tarea programada que falló aparece con su nombre', () => {
    const r = filasDelSistema({ ...bien, tareasFallando: ['Tarea X'] });
    expect(fila(r, 'tareas')).toMatchObject({ color: 'red', texto: 'Falló: Tarea X' });
  });

  it('sin datos todavía no asusta ni da por bueno', () => {
    const r = filasDelSistema({ ahoraMs: AHORA });
    expect(r.every((x) => x.color === 'unknown')).toBe(true);
    expect(estadoGeneral(r).texto).toBe('Todavía no llegaron los datos');
    expect(estadoGeneral(filasDelSistema({ ...bien, stockIso: null })).texto).toBe(
      'Bien, pero falta 1 dato'
    );
  });
});
