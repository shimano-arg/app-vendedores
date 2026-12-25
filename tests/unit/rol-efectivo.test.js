// @ts-nocheck
import { describe, expect, it } from 'vitest';
import { EXIGIR_2FA_ADMIN, rolEfectivo } from '../../functions/core/rol-efectivo.js';

const T = { firebase: { sign_in_second_factor: 'totp', second_factor_identifier: 'F1' } };
const F1 = { factorId: 'F1' };
const r = (role, token, doc2fa, exigir = true) => rolEfectivo({ role, token, doc2fa, exigir });

describe('rolEfectivo', () => {
  it('admin con el celular aprobado conserva el rol', () => {
    expect(r('admin', T, F1)).toBe('admin');
    expect(r('Admin ', T, F1)).toBe('admin');
  });

  it('admin sin segundo paso o con un celular no aprobado no tiene rol', () => {
    expect(r('admin', T, { factorId: 'F2' })).toBe(null);
    expect(r('admin', T, null)).toBe(null);
    expect(r('admin', {}, F1)).toBe(null);
    expect(r('admin', undefined, F1)).toBe(null);
  });

  it('un identificador vacío o ausente nunca coincide', () => {
    const sinId = { firebase: { sign_in_second_factor: 'totp' } };
    const vacio = { firebase: { sign_in_second_factor: 'totp', second_factor_identifier: '' } };
    expect(r('admin', sinId, {})).toBe(null);
    expect(r('admin', vacio, { factorId: '' })).toBe(null);
  });

  it('SMS no vale como segundo paso', () => {
    const sms = { firebase: { ...T.firebase, sign_in_second_factor: 'phone' } };
    expect(r('admin', sms, F1)).toBe(null);
  });

  it('sin la exigencia, admin queda como hoy', () => {
    expect(r('admin', {}, null, false)).toBe('admin');
  });

  it('los demás roles no cambian', () => {
    for (const x of ['vendedor', 'interno', 'gerente', 'viewer']) expect(r(x, {}, null)).toBe(x);
  });

  it('un rol que no es texto, o vacío, no es un rol', () => {
    expect(r(['admin'], T, F1)).toBe(null);
    expect(r('', T, F1)).toBe(null);
    expect(r(undefined, T, F1)).toBe(null);
  });

  it('esta versión todavía no obliga', () => {
    expect(EXIGIR_2FA_ADMIN).toBe(false);
  });
});
