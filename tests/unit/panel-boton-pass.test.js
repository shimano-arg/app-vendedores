// @ts-nocheck
// Botón "Pass" del Panel: ejecuta la función real con dobles. No manda mails.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const SRC = readFileSync(new URL('../../src/domains/admin-users.js', import.meta.url), 'utf8');
const i = SRC.indexOf('window.changeUserPassword = ');
const CUERPO = SRC.slice(i, SRC.indexOf('\nwindow.saveUserRole', i));

function armar({ rol = 'admin', respuestas = [], envio, registro } = {}) {
  const orden = [];
  const fbAuth = {
    languageCode: null,
    sendPasswordResetEmail: vi.fn(async () => {
      orden.push(fbAuth.languageCode);
      if (envio) throw envio;
    }),
  };
  const update = vi.fn(async () => {
    if (registro) throw registro;
  });
  const doc = vi.fn(() => ({ update }));
  const callable = vi.fn(async () => ({ data: { ok: true } }));
  const firebase = {
    app: () => ({ functions: () => ({ httpsCallable: () => callable }) }),
    firestore: { FieldValue: { serverTimestamp: () => 'AHORA' } },
  };
  const prompt = vi.fn(() => (respuestas.length ? respuestas.shift() : null));
  const alert = vi.fn();
  const window = {};
  new Function(
    'window',
    'userRole',
    'prompt',
    'alert',
    'fbAuth',
    'fbDb',
    'firebase',
    'currentUser',
    'showSyncTag',
    'console',
    CUERPO
  )(
    window,
    rol,
    prompt,
    alert,
    fbAuth,
    { collection: () => ({ doc }) },
    firebase,
    { email: 'admin@test.invalid' },
    vi.fn(),
    { error: vi.fn(), warn: vi.fn() }
  );
  return { run: window.changeUserPassword, prompt, alert, fbAuth, orden, update, doc, callable };
}

describe('Panel: botón Pass', () => {
  it('el cartel dice qué opción cambia la contraseña con la que se entra', async () => {
    const t = armar();
    await t.run('u1', 'v@test.invalid');
    const texto = t.prompt.mock.calls[0][0];
    expect(texto).toMatch(/1\) Mandarle un mail/);
    expect(texto).toMatch(/solo si entra con Google/);
    expect(texto).not.toMatch(/password|gate|Firebase|clickea/i);
    expect(t.prompt.mock.calls[0][1]).toBe('1');
  });

  it('opción 1: manda el mail en español y deja registrado quién lo pidió', async () => {
    const t = armar({ respuestas: ['1'] });
    await t.run('u1', 'v@test.invalid');
    expect(t.fbAuth.sendPasswordResetEmail).toHaveBeenCalledWith('v@test.invalid');
    expect(t.orden).toEqual(['es']);
    expect(t.doc).toHaveBeenCalledWith('u1');
    expect(t.update).toHaveBeenCalledWith({
      passwordChangedBy: 'admin@test.invalid',
      passwordChangedAt: 'AHORA',
      passwordResetMethod: 'firebase_email',
    });
    expect(t.callable).not.toHaveBeenCalled();
    expect(t.alert.mock.calls[0][0]).toMatch(/hasta que la cambie, sigue valiendo la actual/i);
  });

  it('si el mail falla, lo dice en claro y no registra un cambio', async () => {
    const envio = Object.assign(new Error('x'), { code: 'auth/too-many-requests' });
    const t = armar({ respuestas: ['1'], envio });
    await t.run('u1', 'v@test.invalid');
    expect(t.update).not.toHaveBeenCalled();
    expect(t.alert.mock.calls[0][0]).toMatch(/No se pudo mandar el mail/);
    expect(t.alert.mock.calls[0][0]).toContain('auth/too-many-requests');
  });

  it('si solo falla el registro, el mail igual se informa como enviado', async () => {
    const t = armar({ respuestas: ['1'], registro: new Error('x') });
    await t.run('u1', 'v@test.invalid');
    expect(t.alert).toHaveBeenCalledTimes(1);
    expect(t.alert.mock.calls[0][0]).toMatch(/Listo/);
  });

  it('opción 2: cambia solo la segunda clave y no manda mails', async () => {
    const t = armar({ respuestas: ['2', 'clave-nueva'] });
    await t.run('u1', 'v@test.invalid');
    expect(t.callable).toHaveBeenCalledWith({ targetUid: 'u1', password: 'clave-nueva' });
    expect(t.fbAuth.sendPasswordResetEmail).not.toHaveBeenCalled();
  });

  it('cancelar, otra respuesta, sin email o sin ser admin: no hace nada', async () => {
    for (const [op, email] of [
      [{ respuestas: [null] }, 'v@test.invalid'],
      [{ respuestas: ['9'] }, 'v@test.invalid'],
      [{ respuestas: ['1'] }, ''],
      [{ respuestas: ['1'], rol: 'gerente' }, 'v@test.invalid'],
    ]) {
      const t = armar(op);
      await t.run('u1', email);
      expect(t.fbAuth.sendPasswordResetEmail).not.toHaveBeenCalled();
      expect(t.callable).not.toHaveBeenCalled();
      expect(t.update).not.toHaveBeenCalled();
    }
  });
});
