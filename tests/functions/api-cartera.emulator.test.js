// La función `api` completa en los emuladores de Functions, Firestore y Auth:
// sesiones reales del emulador, sin nada falso. Se corre a mano:
//   firebase emulators:exec --project demo-api --only functions,firestore,auth \
//     "npx vitest run tests/functions/api-cartera.emulator.test.js"
import { describe, expect, it } from 'vitest';

const FS = process.env.FIRESTORE_EMULATOR_HOST;
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const PROYECTO = process.env.GCLOUD_PROJECT;
const listo = Boolean(FS && AUTH && PROYECTO && process.env.API_EMULADOR === '1');

describe('api en los emuladores', () => {
  it('corre solo con API_EMULADOR=1 y los tres emuladores', () => {
    expect(process.env.API_EMULADOR === '1').toBe(listo);
  });
});

if (listo) {
  const API = `http://127.0.0.1:5001/${PROYECTO}/southamerica-east1/api/v1/cartera`;
  const valor = (v) => (typeof v === 'boolean' ? { booleanValue: v } : { stringValue: v });
  const sembrar = (ruta, datos) =>
    fetch(`http://${FS}/v1/projects/${PROYECTO}/databases/(default)/documents/${ruta}`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: Object.fromEntries(Object.entries(datos).map(([k, v]) => [k, valor(v)])),
      }),
    }).then((r) => expect(r.status).toBe(200));
  const cuenta = async (nombre) => {
    const r = await fetch(
      `http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=falsa`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: `${nombre}@ejemplo.test`,
          password: 'clave-de-prueba',
          returnSecureToken: true,
        }),
      }
    );
    const { localId, idToken } = await r.json();
    return { uid: localId, token: idToken };
  };
  const estado = async (ruta, token) =>
    (await fetch(API + ruta, { headers: token ? { Authorization: `Bearer ${token}` } : {} }))
      .status;
  const alterar = (token, cambios) => {
    const [cab, cuerpo, firma] = token.split('.');
    const datos = { ...JSON.parse(Buffer.from(cuerpo, 'base64url')), ...cambios };
    return [cab, Buffer.from(JSON.stringify(datos)).toString('base64url'), firma].join('.');
  };

  describe('GET /v1/cartera con sesiones del emulador', () => {
    it('cada rol, cartera ajena, sin sesión y sesión vencida', async () => {
      await sembrar('app_config/feature_flags', { cartera_api_enabled: true });
      await sembrar('cartera_vendor/VENDEDOR%20A', { vendorKey: 'VENDEDOR A' });
      await sembrar('cartera_vendor/VENDEDOR%20B', { vendorKey: 'VENDEDOR B' });
      const esperado = {
        admin: [200, 200, 200],
        gerente: [200, 200, 200],
        interno: [200, 200, 200],
        vendedor: [200, 403, 200],
        viewer: [403, 403, 403],
      };
      const real = {};
      let vendedor;
      for (const role of Object.keys(esperado)) {
        const { uid, token } = await cuenta(role);
        await sembrar(`roles/${uid}`, { role, vendor: 'VENDEDOR A' });
        if (role === 'vendedor') vendedor = token;
        real[role] = [
          await estado('/VENDEDOR%20A', token),
          await estado('/VENDEDOR%20B', token),
          await estado('', token),
        ];
      }
      expect(real).toEqual(esperado);

      const sinRol = await cuenta('sinrol');
      expect(await estado('/VENDEDOR%20A', sinRol.token)).toBe(403);
      expect(await estado('/VENDEDOR%20A')).toBe(401);
      expect(await estado('/VENDEDOR%20A', 'cualquier-cosa')).toBe(401);
      expect(await estado('/VENDEDOR%20A', alterar(vendedor, { exp: 1_700_000_000 }))).toBe(401);
      expect(await estado('/VENDEDOR%20A', alterar(vendedor, { aud: 'otro-proyecto' }))).toBe(401);
    }, 40_000);
  });
}
