// @ts-nocheck
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  aprobarDesdePanel,
  queMostrar,
  reiniciarDesdePanel,
} from '../../src/domains/doble-verificacion-panel.js';

const SRC = readFileSync(new URL('../../src/domains/admin-users.js', import.meta.url), 'utf8');
function deps({ respuesta = null, llamar } = {}) {
  return {
    preguntar: vi.fn(() => respuesta),
    avisar: vi.fn(),
    llamar: vi.fn(llamar || (async () => ({ ok: true }))),
    refrescar: vi.fn(),
  };
}

describe('qué muestra cada fila de administrador', () => {
  it('estado y botones de los demás', () => {
    expect(queMostrar('aprobado', false)).toEqual({ texto: 'Activada', botones: ['Reiniciar'] });
    expect(queMostrar('falta_aprobar', false)).toEqual({
      texto: 'Falta aprobar',
      botones: ['Aprobar', 'Reiniciar'],
    });
    expect(queMostrar('falta', false)).toEqual({ texto: 'Falta activar', botones: [] });
  });

  it('en la fila propia no se puede aprobar ni reiniciar', () => {
    expect(queMostrar('aprobado', true).botones).toEqual([]);
    expect(queMostrar('falta_aprobar', true).botones).toEqual(['Ver mi código']);
    expect(queMostrar('falta', true).botones).toEqual(['Activar']);
  });

  it('si no se pudo leer el estado, lo dice y no ofrece nada', () => {
    expect(queMostrar(undefined, false)).toEqual({ texto: 'Sin datos', botones: [] });
  });
});

describe('aprobar', () => {
  it('pide el código y lo manda', async () => {
    const d = deps({ respuesta: '123 456' });
    await aprobarDesdePanel('u1', 'a@test.invalid', d);
    expect(d.preguntar.mock.calls[0][0]).toMatch(/en persona o por teléfono/);
    expect(d.llamar).toHaveBeenCalledWith('aprobar2faDeCF', {
      targetUid: 'u1',
      codigo: '123 456',
    });
    expect(d.refrescar).toHaveBeenCalled();
  });

  it('cancelar no hace nada', async () => {
    const d = deps();
    await aprobarDesdePanel('u1', 'a@test.invalid', d);
    expect(d.llamar).not.toHaveBeenCalled();
    expect(d.avisar).not.toHaveBeenCalled();
  });

  it('el rechazo del servidor se muestra tal cual, porque ya dice qué hacer', async () => {
    const d = deps({
      respuesta: '000000',
      llamar: async () => {
        throw Object.assign(new Error('Ese código no corresponde.'), {
          code: 'functions/invalid-argument',
        });
      },
    });
    await aprobarDesdePanel('u1', 'a@test.invalid', d);
    expect(d.avisar).toHaveBeenCalledWith('Ese código no corresponde.');
  });
});

describe('reiniciar', () => {
  it('pide escribir SI', async () => {
    for (const [respuesta, veces] of [
      ['SI', 1],
      [' si ', 1],
      ['no', 0],
      ['', 0],
      [null, 0],
    ]) {
      const d = deps({ respuesta });
      await reiniciarDesdePanel('u1', 'a@test.invalid', d);
      expect(d.llamar).toHaveBeenCalledTimes(veces);
      expect(d.preguntar.mock.calls[0][0]).toBe(
        'Se va a cerrar la sesión de a@test.invalid y va a tener que activar un celular nuevo. Escribí SI para seguir:'
      );
    }
  });
});

describe('admin-users.js', () => {
  it('la celda nueva va solo en las filas de administradores', () => {
    expect(SRC).toContain("d.role === 'admin' ? celdaDobleVerificacion(docId, d.email) :");
  });

  it('el estado se carga después y no frena el Panel', () => {
    expect(SRC).toMatch(/^ {4}pintarDobleVerificacion\(currentUser\.uid\);$/m);
  });
});
