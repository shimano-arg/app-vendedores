// @ts-nocheck
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { crearTotp } from '../../src/totp-firebase.js';

const INDEX = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const NAVEGADOR = readFileSync(
  new URL('../navegador/doble-verificacion.mjs', import.meta.url),
  'utf8'
);
const totp = (extra = {}) => crearTotp({ pedirCodigo: vi.fn(), ...extra });
const pedido = () =>
  Object.assign(new Error('x'), { code: 'auth/multi-factor-auth-required', resolver: {} });

describe('código de 6 números', () => {
  it('acepta espacios y rechaza lo que no son 6 números', () => {
    const { limpiarCodigo } = totp();
    expect(limpiarCodigo(' 123 456 ')).toBe('123456');
    for (const x of ['12345', '1234567', '12a456', '', null, undefined]) {
      expect(limpiarCodigo(x)).toBe(null);
    }
  });
});

describe('conCodigo', () => {
  it('sin doble verificación, el ingreso queda igual', async () => {
    const pedirCodigo = vi.fn();
    expect(await totp({ pedirCodigo }).conCodigo(async () => 'adentro')).toBe('adentro');
    expect(pedirCodigo).not.toHaveBeenCalled();
  });

  it('los demás errores salen tal cual', async () => {
    const pedirCodigo = vi.fn();
    const mala = Object.assign(new Error('x'), { code: 'auth/invalid-credential' });
    await expect(
      totp({ pedirCodigo }).conCodigo(async () => {
        throw mala;
      })
    ).rejects.toBe(mala);
    expect(pedirCodigo).not.toHaveBeenCalled();
  });

  it('cuando Google pide el código, lo pide y entra', async () => {
    const pedirCodigo = vi.fn(async () => 'credencial');
    const e = pedido();
    const r = await totp({ pedirCodigo }).conCodigo(async () => {
      throw e;
    });
    expect(r).toBe('credencial');
    expect(pedirCodigo).toHaveBeenCalledWith(e.resolver);
  });

  it('si cancela, lo dice en claro', async () => {
    await expect(
      totp({ pedirCodigo: async () => null }).conCodigo(async () => {
        throw pedido();
      })
    ).rejects.toMatchObject({
      code: 'app/codigo-cancelado',
      message: 'No entraste: falta el código de tu celular. Probá de nuevo.',
    });
  });
});

describe('index.html', () => {
  it('usa la versión de Firebase con la que se probó en el navegador', () => {
    const version = NAVEGADOR.match(/firebasejs\/([\d.]+)/)[1];
    expect(
      INDEX.includes(`firebasejs/${version}/firebase-auth-compat.js`),
      'Repetir la prueba de navegador de la doble verificación con la versión nueva'
    ).toBe(true);
  });

  it('todas las formas de ingreso pasan por el pedido de código', () => {
    const src = INDEX.replace(/^\s*\/\/.*$/gm, '');
    for (const metodo of [
      'signInWithEmailAndPassword(',
      'signInWithPopup(',
      'signInWithEmailLink(',
      'getRedirectResult(',
    ]) {
      const usos = src.split(`fbAuth.${metodo}`).length - 1;
      const envueltos = src.split(`_conCodigo(() => fbAuth.${metodo}`).length - 1;
      expect(usos).toBeGreaterThan(0);
      expect(envueltos).toBe(usos);
    }
  });
});
