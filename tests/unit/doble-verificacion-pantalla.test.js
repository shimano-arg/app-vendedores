// @ts-nocheck
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  crearActivacion,
  hayQueAvisar,
  TEXTO_CODIGO_CORTO,
} from '../../src/domains/doble-verificacion.js';

const leer = (f) => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');

function armar({
  estados = [{ estado: 'falta' }],
  confirmado = true,
  empezar,
  activar,
  mail,
} = {}) {
  const pasos = [];
  const avisos = [];
  const user = {
    email: 'a@test.invalid',
    emailVerified: confirmado,
    reload: vi.fn(async () => {}),
    getIdToken: vi.fn(async () => 'x'),
    sendEmailVerification: vi.fn(mail || (async () => {})),
  };
  const auth = { languageCode: null };
  const totp = {
    limpiarCodigo: (t) =>
      /^\d{6}$/.test(String(t).replace(/\s/g, '')) ? t.replace(/\s/g, '') : null,
    empezar: vi.fn(empezar || (async () => ({ sharedSecretKey: 'CLAVEQR', sessionInfo: 'S' }))),
    activar: vi.fn(activar || (async () => {})),
  };
  const miEstado = vi.fn(async () => (estados.length > 1 ? estados.shift() : estados[0]));
  const vista = {
    mostrar: (paso, datos) => pasos.push([paso, datos]),
    avisar: (t) => avisos.push(t),
  };
  const a = crearActivacion({ user, auth, totp, miEstado, vista });
  return { a, pasos, avisos, user, auth, totp, miEstado, ultimo: () => pasos.at(-1) };
}
const falla = (code) => async () => {
  throw Object.assign(new Error(code), { code });
};

afterEach(() => vi.restoreAllMocks());

describe('activar la doble verificación', () => {
  it('sin el email confirmado, primero manda el mail en español y no pide el QR', async () => {
    const t = armar({ confirmado: false });
    await t.a.abrir();
    expect(t.ultimo()[0]).toBe('email');
    await t.a.mandarMail();
    expect(t.auth.languageCode).toBe('es');
    expect(t.user.sendEmailVerification).toHaveBeenCalledTimes(1);
    expect(t.ultimo()).toEqual(['email-enviado', { email: 'a@test.invalid' }]);
    expect(t.totp.empezar).not.toHaveBeenCalled();
  });

  it('"Ya lo confirmé" sigue solo si es cierto', async () => {
    const t = armar({ confirmado: false });
    await t.a.abrir();
    await t.a.yaConfirme();
    expect(t.avisos.at(-1)).toMatch(/Todavía no figura confirmado/);
    expect(t.totp.empezar).not.toHaveBeenCalled();
    t.user.emailVerified = true;
    await t.a.yaConfirme();
    expect(t.user.getIdToken).toHaveBeenCalledWith(true);
    expect(t.ultimo()[0]).toBe('qr');
  });

  it('muestra el QR y la clave para copiar', async () => {
    const t = armar();
    await t.a.abrir();
    expect(t.ultimo()).toEqual([
      'qr',
      {
        clave: 'CLAVEQR',
        url: 'otpauth://totp/App%20Vendedores:a%40test.invalid?secret=CLAVEQR&issuer=App%20Vendedores',
      },
    ]);
  });

  it('al terminar muestra el código corto y cómo pasarlo', async () => {
    const t = armar({
      estados: [{ estado: 'falta' }, { estado: 'falta_aprobar', codigo: '012345' }],
    });
    await t.a.abrir();
    await t.a.confirmar('123 456');
    expect(t.totp.activar).toHaveBeenCalledWith(t.user, 'S', '123456');
    expect(t.ultimo()).toEqual(['codigo', { codigo: '012345' }]);
    expect(TEXTO_CODIGO_CORTO).toBe(
      'Decíselo en persona o por teléfono a otro administrador. No lo mandes por mail ni por la app.'
    );
  });

  it('un código equivocado se puede volver a escribir', async () => {
    const t = armar({ activar: falla('INVALID_CODE') });
    await t.a.abrir();
    await t.a.confirmar('12');
    expect(t.avisos.at(-1)).toMatch(/6 números/);
    expect(t.totp.activar).not.toHaveBeenCalled();
    await t.a.confirmar('123456');
    expect(t.avisos.at(-1)).toMatch(/hora automática/);
    expect(t.ultimo()[0]).toBe('qr');
  });

  it('si la sesión es vieja, pide volver a entrar', async () => {
    for (const code of ['CREDENTIAL_TOO_OLD_LOGIN_AGAIN', 'auth/requires-recent-login']) {
      const t = armar({ empezar: falla(code) });
      await t.a.abrir();
      expect(t.ultimo()[0]).toBe('volver-a-entrar');
      const u = armar({ activar: falla(code) });
      await u.a.abrir();
      await u.a.confirmar('123456');
      expect(u.ultimo()[0]).toBe('volver-a-entrar');
    }
  });

  it('cerrar a mitad de camino no deja nada: al reabrir usa una clave nueva', async () => {
    let n = 0;
    const t = armar({
      empezar: async () => ({ sharedSecretKey: `K${++n}`, sessionInfo: `S${n}` }),
    });
    await t.a.abrir();
    await t.a.abrir();
    expect(t.totp.activar).not.toHaveBeenCalled();
    expect(t.ultimo()[1].clave).toBe('K2');
    await t.a.confirmar('123456');
    expect(t.totp.activar).toHaveBeenCalledWith(t.user, 'S2', '123456');
  });

  it('activado en otro equipo: explica cómo ver el código', async () => {
    const t = armar({ estados: [{ estado: 'falta_aprobar' }] });
    await t.a.abrir();
    expect(t.ultimo()[0]).toBe('entrar-con-celular');
    expect(t.totp.empezar).not.toHaveBeenCalled();
  });

  it('ya aprobado: lo dice y no ofrece nada más', async () => {
    const t = armar({ estados: [{ estado: 'aprobado' }] });
    await t.a.abrir();
    expect(t.ultimo()[0]).toBe('aprobado');
    expect(t.totp.empezar).not.toHaveBeenCalled();
  });

  it('una falla cualquiera se explica y no muestra el código técnico solo', async () => {
    const t = armar({ mail: falla('auth/too-many-requests'), confirmado: false });
    await t.a.abrir();
    await t.a.mandarMail();
    expect(t.avisos.at(-1)).toMatch(/Esperá unos minutos/);
    const u = armar({ empezar: falla('RARO') });
    await u.a.abrir();
    expect(u.ultimo()).toEqual(['error', { codigo: 'RARO' }]);
  });

  it('la clave nunca va a la consola ni se guarda', async () => {
    const salida = [];
    for (const m of ['log', 'warn', 'error', 'info']) {
      vi.spyOn(console, m).mockImplementation((...x) => salida.push(JSON.stringify(x)));
    }
    const t = armar({ activar: falla('RARO') });
    await t.a.abrir();
    await t.a.confirmar('123456');
    expect(salida.join()).not.toMatch(/CLAVEQR|123456/);
    const src = leer('src/domains/doble-verificacion.js');
    const guardados = [...src.matchAll(/(?:local|session)Storage\.setItem\(([^)]*)\)/g)];
    for (const g of guardados) expect(g[1]).toMatch(/^POSPUESTO,/);
  });
});

describe('aviso para activarla', () => {
  it('aparece si falta algo y no lo pospuso hoy', () => {
    expect(hayQueAvisar('falta', null, '2026-12-24')).toBe(true);
    expect(hayQueAvisar('falta_aprobar', '2026-12-23', '2026-12-24')).toBe(true);
    expect(hayQueAvisar('falta', '2026-12-24', '2026-12-24')).toBe(false);
    expect(hayQueAvisar('aprobado', null, '2026-12-24')).toBe(false);
  });

  it('solo se consulta para administradores', () => {
    const usos = leer('index.html')
      .split('\n')
      .filter((l) => l.includes('avisarDobleVerificacion('));
    expect(usos).toHaveLength(1);
    expect(usos[0]).toContain("if (userRole === 'admin'");
  });

  it('la pantalla se carga aparte, no en el arranque', () => {
    expect(leer('sw.js')).toContain("'./chunks/doble-verificacion.js'");
    expect(leer('src/main.js')).toMatch(
      /installChunkStubs\('doble-verificacion', \[\s*'abrirDobleVerificacion',\s*'avisarDobleVerificacion',?\s*\]\)/
    );
    expect(leer('build.js')).toMatch(
      /'doble-verificacion': \[\s*'abrirDobleVerificacion',\s*'avisarDobleVerificacion',?\s*\]/
    );
  });
});
