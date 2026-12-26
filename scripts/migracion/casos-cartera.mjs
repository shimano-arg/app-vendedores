#!/usr/bin/env node
// Casos que las capturas no ven, en Chrome y contra los emuladores: cambio de
// sesión, respuestas lentas y fallas.
//   node scripts/migracion/casos-cartera.mjs <sitio> <vieja|nueva>
import * as N from './cartera-navegador.mjs';

const [dir, modo] = process.argv.slice(2);
const nueva = modo === 'nueva';
const usuarios = await N.prepararDatos();
await N.sembrar('app_config/feature_flags', { cartera_react_enabled: nueva });
const sitio = await N.servir(dir);
const chrome = await N.abrirChrome();
let fallas = 0;
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const ver = (p) =>
  p.evaluate(() => ({
    abierto: document.querySelector('#cartera-modal').classList.contains('open'),
    vendedor: document.querySelector('#cartera-vendor-select').value,
    bloqueado: document.querySelector('#cartera-vendor-select').disabled,
    opciones: document.querySelector('#cartera-vendor-select').options.length - 1,
    filas: document.querySelectorAll('#cartera-table tbody tr').length,
    subtitulo: document.querySelector('#cartera-subtitle').textContent,
    selectores: document.querySelectorAll('#cartera-vendor-select').length,
  }));
async function caso(nombre, usuario, f) {
  const contexto = await chrome.createBrowserContext();
  try {
    const { pagina } = await N.entrar(contexto, sitio.url, usuario, N.TAMANOS.computadora);
    if (nueva) await N.guardarReact(pagina);
    const [real, esperado] = await f(pagina);
    const ok = JSON.stringify(real) === JSON.stringify(esperado);
    if (!ok) fallas++;
    console.log(ok ? 'bien ' : 'MAL  ', nombre, ok ? '' : JSON.stringify({ real, esperado }));
  } catch (e) {
    fallas++;
    console.log('MAL  ', nombre, String(e).slice(0, 200));
  } finally {
    await contexto.close();
  }
}
/** Demora o rompe la lectura de una cartera. */
const alterar = (p, vendedor, ms, codigo) =>
  p.evaluate(
    (v, t, c) => {
      const { prototype } = window.firebase.firestore.DocumentReference;
      const original = prototype.get;
      prototype.get = async function (...a) {
        if (this.path !== `cartera_vendor/${v}`) return original.apply(this, a);
        await new Promise((r) => setTimeout(r, t));
        if (c) throw Object.assign(new Error(`falla de ${v}`), { code: c });
        return original.apply(this, a);
      };
    },
    vendedor,
    ms,
    codigo
  );
const cerrar = (p) => p.evaluate(() => document.querySelector('.cartera-close').click());
const cambiarA = async (p, u) => {
  await p.evaluate(async ({ email, password }) => {
    const auth = window.firebase.auth();
    await auth.signOut();
    // La app está limpiando lo suyo: el primer intento puede cortarse.
    for (let i = 0; ; i++) {
      await new Promise((r) => setTimeout(r, 500));
      try {
        return void (await auth.signInWithEmailAndPassword(email, password));
      } catch (e) {
        if (i === 5) throw e;
      }
    }
  }, u);
  await p.waitForFunction(
    ({ role, vendor }) => window.userRole === role && window.assignedVendor === vendor,
    {},
    u
  );
};
const VACIO = 'Seleccioná un vendedor para ver su cartera.';

await caso('cambio de sesión: empieza de cero', usuarios.admin, async (p) => {
  await N.abrir(p);
  await p.waitForFunction(() => document.querySelector('#cartera-vendor-select').options.length > 1);
  await p.select('#cartera-vendor-select', 'PACHI');
  await N.lista(p);
  await cambiarA(p, usuarios.vendedor);
  const limpio = await ver(p);
  await N.abrir(p);
  await N.lista(p);
  const d = await ver(p);
  return [
    [limpio.abierto, limpio.filas, limpio.opciones, limpio.subtitulo, d.vendedor, d.bloqueado, d.opciones, d.filas],
    [false, 0, 0, VACIO, 'GONZALO DE LA ROSA', true, 1, 47],
  ];
});

await caso('cambio de sesión con una respuesta en camino', usuarios.vendedor, async (p) => {
  await alterar(p, 'GONZALO DE LA ROSA', 2500);
  await N.abrir(p);
  await esperar(600);
  await cambiarA(p, usuarios.sinfoto);
  await esperar(3500);
  const d = await ver(p);
  return [[d.abierto, d.filas, d.subtitulo], [false, 0, VACIO]];
});

await caso('cerrar y reabrir con red lenta', usuarios.vendedor, async (p) => {
  await alterar(p, 'GONZALO DE LA ROSA', 1500);
  await N.abrir(p);
  await esperar(500);
  await cerrar(p);
  await N.abrir(p);
  await N.lista(p);
  await esperar(1800);
  const d = await ver(p);
  return [[d.abierto, d.filas, d.selectores, d.vendedor], [true, 47, 1, 'GONZALO DE LA ROSA']];
});

if (nueva) {
  await caso('falla con la pantalla cerrada: vuelve la vieja y sigue cerrada', usuarios.vendedor, async (p) => {
    const avisos = await p.evaluateHandle(() => {
      const l = [];
      window.Sentry = { captureException: (e) => l.push(e.message) };
      return l;
    });
    await alterar(p, 'GONZALO DE LA ROSA', 800, 'unavailable');
    await N.abrir(p);
    await p.waitForFunction(() => window.__carteraReact);
    await cerrar(p);
    await esperar(2500);
    const d = await ver(p);
    return [[d.abierto, d.selectores, await avisos.jsonValue()], [false, 1, ['cartera-react: unavailable']]];
  });

  await caso('un archivo de React dañado: abre la vieja y borra la copia', usuarios.vendedor, async (p) => {
    await p.evaluate(async () => {
      window.loadChunk = async () => {};
      delete window.__carteraReact;
    });
    await N.abrir(p);
    await N.lista(p);
    const queda = await p.evaluate(() => caches.has('shimano-react-19-3-1'));
    const d = await ver(p);
    return [[queda, d.filas, d.selectores], [false, 47, 1]];
  });
}
await chrome.close();
sitio.cerrar();
console.log(fallas ? `${fallas} casos mal` : 'todos los casos bien');
process.exit(fallas ? 1 : 0);
