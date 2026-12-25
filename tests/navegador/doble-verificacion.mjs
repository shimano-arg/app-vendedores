/**
 * Doble verificación en un Chrome real, con la misma librería de Firebase que
 * usa la app y un servidor local que imita a Google (valida códigos de
 * verdad). No toca cuentas ni proyectos. Repetir si cambia la versión de
 * Firebase (tests/unit/totp-firebase.test.js avisa si no coincide).
 *   node tests/navegador/doble-verificacion.mjs
 */
import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';

const SDK = 'https://www.gstatic.com/firebasejs/10.7.1/';
const CHROME = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => p && existsSync(p));
if (!CHROME) throw new Error('No encontré Chrome: indicá su ruta en CHROME_PATH.');

const RAIZ = fileURLToPath(new URL('../../', import.meta.url));
const armar = async (contents) =>
  (
    await build({
      stdin: { contents, resolveDir: RAIZ },
      bundle: true,
      format: 'iife',
      write: false,
    })
  ).outputFiles[0].text;
// Igual que la app: el arranque por un lado y las pantallas en su chunk.
const arranque = await armar(
  "import { conCodigo } from './src/con-codigo.js'; import { loadChunk } from './src/loader.js'; Object.assign(window, { conCodigo, loadChunk });"
);
const chunk = await armar("import './src/domains/doble-verificacion.js';");
let chunkCaido = false;

const CLAVE = 'JBSWY3DPEHPK3PXP';
function codigo(desfase = 0) {
  const bits = [...CLAVE]
    .map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'))
    .join('');
  const clave = Buffer.from(bits.match(/.{8}/g).map((x) => Number.parseInt(x, 2)));
  const paso = Buffer.alloc(8);
  paso.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + desfase));
  const h = createHmac('sha1', clave).update(paso).digest();
  const n = h.readUInt32BE(h[19] & 15) & 0x7fffffff;
  return String(n % 1e6).padStart(6, '0');
}
const vale = (c) => [-1, 0, 1].some((d) => codigo(d) === c);
const malo = () => ['000000', '111111', '222222', '333333'].find((c) => !vale(c));

let celular = null;
let vencida = false;
let sinEncabezados = 0;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function sesion(con2) {
  const n = Math.floor(Date.now() / 1000);
  const firebase = { sign_in_provider: 'password' };
  if (con2) {
    Object.assign(firebase, { sign_in_second_factor: 'totp', second_factor_identifier: 'E1' });
  }
  const datos = { sub: 'u1', user_id: 'u1', iat: n, exp: n + 3600, auth_time: n, firebase };
  return {
    idToken: `${b64({ alg: 'none' })}.${b64(datos)}.x`,
    refreshToken: con2 ? 'R2' : 'R1',
    expiresIn: '3600',
    localId: 'u1',
  };
}
function google(ruta, b, crudo) {
  if (ruta.includes('securetoken')) {
    const s = sesion(crudo.includes('R2'));
    return {
      id_token: s.idToken,
      access_token: s.idToken,
      refresh_token: s.refreshToken,
      expires_in: '3600',
      user_id: 'u1',
    };
  }
  if (ruta.endsWith('signInWithPassword')) {
    if (b.password !== 'clave-1') return 'INVALID_LOGIN_CREDENTIALS';
    return celular
      ? { localId: 'u1', mfaPendingCredential: 'P', mfaInfo: [celular] }
      : { ...sesion(false), registered: true };
  }
  if (ruta.endsWith('accounts:lookup')) {
    return { users: [{ localId: 'u1', emailVerified: true, mfaInfo: celular ? [celular] : [] }] };
  }
  const c = b.totpVerificationInfo?.verificationCode;
  if (ruta.endsWith('mfaEnrollment:start')) {
    return { totpSessionInfo: { sharedSecretKey: CLAVE, sessionInfo: 'S' } };
  }
  if (ruta.endsWith('mfaEnrollment:finalize')) {
    if (!vale(c) || b.totpVerificationInfo.sessionInfo !== 'S') return 'INVALID_CODE';
    celular = { mfaEnrollmentId: 'E1', displayName: b.displayName, totpInfo: {} };
    return sesion(true);
  }
  if (ruta.endsWith('mfaSignIn:finalize')) {
    if (vencida) return 'INVALID_MFA_PENDING_CREDENTIAL : vencida';
    return b.mfaPendingCredential === 'P' && b.mfaEnrollmentId === 'E1' && vale(c)
      ? sesion(true)
      : 'INVALID_CODE';
  }
  return 'RUTA_DESCONOCIDA';
}
const pagina = `<!doctype html><meta charset="utf-8"><body><script src="${SDK}firebase-app-compat.js"></script><script src="${SDK}firebase-auth-compat.js"></script><script>${arranque}</script></body>`;
const srv = http.createServer((q, r) => {
  let crudo = '';
  q.on('data', (x) => {
    crudo += x;
  });
  q.on('end', () => {
    if (q.url === '/') {
      r.writeHead(200, { 'content-type': 'text/html' });
      r.end(pagina);
      return;
    }
    if (q.url === '/chunks/doble-verificacion.js') {
      r.writeHead(chunkCaido ? 503 : 200, { 'content-type': 'text/javascript' });
      r.end(chunkCaido ? '' : chunk);
      return;
    }
    let b = {};
    try {
      b = JSON.parse(crudo);
    } catch {
      // securetoken manda un formulario, no JSON
    }
    if (q.url.includes('/v2/accounts/mfa') && !q.headers['x-client-version']) sinEncabezados++;
    const resp = google(new URL(q.url, 'http://x').pathname, b, crudo);
    const mal = typeof resp === 'string';
    r.writeHead(mal ? 400 : 200, { 'content-type': 'application/json' });
    r.end(JSON.stringify(mal ? { error: { code: 400, message: resp } } : resp));
  });
});
await new Promise((listo) => srv.listen(0, '127.0.0.1', listo));

let fallas = 0;
const ok = (que, cond, dato = '') => {
  if (!cond) fallas++;
  console.log(cond ? 'OK   ' : 'FALLA', que, dato);
};
const nav = await puppeteer.launch({ executablePath: CHROME, headless: true });
const plazo = setTimeout(() => {
  console.log('FALLA tiempo agotado');
  process.exit(2);
}, 60000);
try {
  const p = await nav.newPage();
  await p.setViewport({ width: 390, height: 760 });
  const consola = [];
  p.on('console', (m) => consola.push(m.text()));
  const abrir = async () => {
  await p.goto(`http://127.0.0.1:${srv.address().port}/`);
  await p.evaluate(() => {
    firebase.initializeApp({ apiKey: 'fake', projectId: 'demo-x' });
    firebase.auth().useEmulator(location.origin, { disableWarnings: true });
    window.entrar = (clave) =>
      conCodigo(() => firebase.auth().signInWithEmailAndPassword('a@test.invalid', clave))
        .then(
          () => 'adentro',
          (e) => `${e.code}|${e.message}`
        );
  });
  };
  await abrir();
  const adentro = () => p.evaluate(() => !!firebase.auth().currentUser);
  const marca = () =>
    p.evaluate(
      async () =>
        (await firebase.auth().currentUser.getIdTokenResult()).claims.firebase.sign_in_second_factor
    );
  const intentar = (clave) =>
    p.evaluate((c) => {
      window.r = window.entrar(c);
    }, clave);
  const resultado = () => p.evaluate(() => window.r);
  const salir = () => p.evaluate(() => firebase.auth().signOut());
  const escribir = async (c) => {
    await p.waitForSelector('#totp-codigo:not([disabled])');
    await p.$eval('#totp-codigo', (el) => {
      el.value = '';
    });
    await p.type('#totp-codigo', c);
    await p.click('#totp-entrar');
  };
  const aviso = async () => {
    await p.waitForFunction(() => document.querySelector('#totp-error')?.textContent);
    return p.$eval('#totp-error', (el) => el.textContent);
  };

  await intentar('clave-1');
  ok('sin activarla, entra como hoy', (await resultado()) === 'adentro');

  await p.evaluate(() => window.loadChunk('doble-verificacion'));
  const activar = (c) =>
    p.evaluate(async (cod) => {
      const u = firebase.auth().currentUser;
      window.s = window.s || (await totp2fa.empezar(u));
      return totp2fa.activar(u, window.s.sessionInfo, cod).then(
        () => 'activada',
        (e) => e.code
      );
    }, c);
  ok('activar con un código malo se rechaza', (await activar(malo())) === 'INVALID_CODE');
  ok('activar con el código bueno', (await activar(codigo())) === 'activada');
  ok('la sesión donde se activó ya queda marcada', (await marca()) === 'totp');
  await salir();

  await abrir(); // desde cero: las pantallas todavía no están cargadas
  await intentar('mala');
  ok('contraseña mala', (await resultado()).startsWith('auth/invalid-credential'));
  ok('con contraseña mala no se pide código', !(await p.$('#totp-codigo')));

  chunkCaido = true;
  await intentar('clave-1');
  ok('si no puede abrir la ventana, lo explica', /^app\/codigo-sin-cargar\|No se pudo abrir/.test(await resultado()));
  chunkCaido = false;
  await intentar('clave-1');
  await p.waitForSelector('#totp-codigo');
  ok('con la contraseña buena pide el código, sin sesión', !(await adentro()));
  await escribir('123');
  ok('avisa si faltan números', /6 números/.test(await aviso()));
  await escribir(malo());
  await p.waitForFunction(() =>
    /hora automática/.test(document.querySelector('#totp-error')?.textContent)
  );
  ok('código malo: explica y sugiere la hora automática', true);
  ok('código malo: sigue sin sesión', !(await adentro()));
  const c = codigo();
  await escribir(`${c.slice(0, 3)} ${c.slice(3)}`);
  ok('después el bueno, con espacio, entra', (await resultado()) === 'adentro');
  ok('la ventana se cierra', !(await p.$('#totp-codigo')));
  ok('la sesión queda marcada', (await marca()) === 'totp');
  await p.evaluate(() => firebase.auth().currentUser.getIdToken(true));
  ok('al renovarla sigue marcada', (await marca()) === 'totp');
  await salir();

  await intentar('clave-1');
  await p.waitForSelector('#totp-cancelar');
  await p.click('#totp-cancelar');
  ok('cancelar lo dice en claro', (await resultado()).startsWith('app/codigo-cancelado|'));
  ok('cancelar no deja sesión ni ventana', !(await adentro()) && !(await p.$('#totp-codigo')));

  vencida = true;
  await intentar('clave-1');
  await escribir(codigo());
  ok('si pasó mucho tiempo, pide empezar de nuevo', /^app\/codigo-vencido/.test(await resultado()));
  ok('y no queda la ventana', !(await p.$('#totp-codigo')));
  // Pantalla de activación, con el servidor de la app simulado.
  celular = null;
  vencida = false;
  await intentar('clave-1');
  await resultado();
  await p.evaluate(() => {
    window.estado = { estado: 'falta' };
    firebase.app().functions = () => ({
      httpsCallable: () => async () => ({ data: window.estado }),
    });
  });
  await p.evaluate(() => window.avisarDobleVerificacion());
  ok('el cartel aparece si falta activarla', !!(await p.$('#doble-verificacion-cartel')));
  if (process.env.CAPTURAS) await p.screenshot({ path: `${process.env.CAPTURAS}/cartel.png` });
  await p.click('#doble-verificacion-cartel button');
  await p.waitForSelector('#doble-verificacion-codigo');
  ok(
    'muestra la clave para copiar',
    (await p.$eval('#doble-verificacion code', (n) => n.textContent)) === CLAVE
  );
  if (process.env.CAPTURAS) await p.screenshot({ path: `${process.env.CAPTURAS}/activar.png` });
  await p.evaluate(() => {
    window.estado = { estado: 'falta_aprobar', codigo: '012345' };
  });
  await p.type('#doble-verificacion-codigo', codigo());
  await p.keyboard.press('Enter');
  await p.waitForSelector('#doble-verificacion-corto');
  ok('activa desde la pantalla y muestra el código corto', !!celular);
  if (process.env.CAPTURAS) await p.screenshot({ path: `${process.env.CAPTURAS}/codigo.png` });
  await p.click('#doble-verificacion > div > button');
  await p.evaluate(() => {
    window.estado = { estado: 'falta' };
    return window.avisarDobleVerificacion();
  });
  ok('el cartel vuelve a estar', !!(await p.$('#doble-verificacion-cartel')));
  await salir();
  await new Promise((r) => setTimeout(r, 200));
  ok('al cerrar sesión se va el cartel', !(await p.$('#doble-verificacion-cartel')));
  celular = null;
  await intentar('clave-1');
  await resultado();
  await p.evaluate(async () => {
    let responder;
    firebase.app().functions = () => ({
      httpsCallable: () => () =>
        new Promise((r) => {
          responder = r;
        }),
    });
    const espera = window.avisarDobleVerificacion();
    await firebase.auth().signOut();
    responder({ data: { estado: 'falta' } });
    await espera;
  });
  ok('si cambió la sesión mientras consultaba, no aparece', !(await p.$('#doble-verificacion-cartel')));
  ok('manda los mismos encabezados que Firebase (App Check)', sinEncabezados === 0);
  ok('la clave del QR no sale en la consola', !consola.join('\n').includes(CLAVE));
} catch (e) {
  ok('la prueba terminó', false, String(e?.stack || e));
}
clearTimeout(plazo);
await nav.close();
srv.close();
console.log(fallas ? `\n${fallas} fallas` : '\nTodo bien');
process.exit(fallas ? 1 : 0);
