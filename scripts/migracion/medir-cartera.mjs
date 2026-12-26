#!/usr/bin/env node
// Mide Cartera con red y procesador de celular: tiempo hasta ver la lista, KB de
// código y lecturas facturadas de Firestore.
//   node scripts/migracion/medir-cartera.mjs <sitio> <vieja|nueva> [repeticiones] [lentitud del procesador: 1 = esta PC] [todos|vendedor|admin]
import * as N from './cartera-navegador.mjs';

const [dir, modo, n = '3', lentitud = '4', quienes = 'todos'] = process.argv.slice(2);
/** 4G común: 80 ms y 5 Mbps. */
const RED = { latency: 80, download: 625_000, upload: 375_000 };
const usuarios = await N.prepararDatos();
await N.sembrar('app_config/feature_flags', { cartera_react_enabled: modo === 'nueva' });
const chrome = await N.abrirChrome();
const sitio = await N.servir(dir);
const medidas = {};

async function medir(pagina, nombre, usuario) {
  // Que la app termine de bajar lo suyo: se mide solo Cartera.
  for (let antes = -1; antes !== sitio.pedidos.length; ) {
    antes = sitio.pedidos.length;
    await new Promise((r) => setTimeout(r, 1500));
  }
  sitio.pedidos.length = 0;
  sitio.red = RED;
  await pagina.emulateNetworkConditions(RED);
  await pagina.emulateCPUThrottling(Number(lentitud));
  await pagina.evaluate(() => {
    window.__lecturas.length = 0;
  });
  const ms = await pagina.evaluate(async (admin) => {
    const hasta = async (listo) => {
      while (!listo()) await new Promise((r) => requestAnimationFrame(r));
    };
    const select = () => document.querySelector('#cartera-vendor-select');
    const t = performance.now();
    window.openCarteraModal();
    if (admin) {
      // Un administrador elige vendedor: se cuenta el tiempo de los dos pasos.
      await hasta(() => select().options.length > 1);
      const s = select();
      const { set } = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
      set.call(s, 'PACHI');
      s.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await hasta(() => document.querySelectorAll('#cartera-table tbody tr').length > 0);
    // Dibujada de verdad, no solo armada.
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
    return performance.now() - t;
  }, usuario.role === 'admin');
  await new Promise((r) => setTimeout(r, 700));
  sitio.red = null;
  const lecturas = await pagina.evaluate(() => window.__lecturas);
  const cuenta = (c) => lecturas.filter(([x]) => x === c).reduce((s, [, k]) => s + k, 0);
  const m = {
    pantalla: await pagina.evaluate(() => (window.__carteraReact ? 'nueva' : 'vieja')),
    ms: Math.round(ms),
    kb: +(sitio.pedidos.filter(([r]) => /react|cartera/.test(r)).reduce((s, [, b]) => s + b, 0) / 1024).toFixed(1),
    carteras: cuenta('cartera_vendor'),
    interruptor: cuenta('app_config'),
  };
  const clave = `${usuario.role} · ${nombre}`;
  medidas[clave] = [...(medidas[clave] ?? []), m];
}

for (let i = 0; i < Number(n); i++) {
  for (const usuario of quienes === 'todos' ? [usuarios.vendedor, usuarios.admin] : [usuarios[quienes]]) {
    const contexto = await chrome.createBrowserContext();
    const listo = async (pagina) => {
      // Con la app ya instalada: el service worker guardó lo suyo y controla la página.
      await pagina.waitForFunction(() => navigator.serviceWorker.controller, { timeout: 30_000 });
      await pagina.evaluate(() => navigator.serviceWorker.ready);
    };
    const { pagina } = await N.entrar(contexto, sitio.url, usuario, N.TAMANOS.celular);
    await listo(pagina);
    await medir(pagina, 'primera vez', usuario);
    await pagina.evaluate(() => document.querySelector('.cartera-close').click());
    await pagina.close();
    const otra = await N.entrar(contexto, sitio.url, usuario, N.TAMANOS.celular);
    await listo(otra.pagina);
    await medir(otra.pagina, 'otra visita del día', usuario);
    await otra.pagina.close();
    // Uso de todos los días: Chrome ya guardó el código preparado de visitas anteriores.
    for (let v = 0; v < 3; v++) {
      const { pagina: p } = await N.entrar(contexto, sitio.url, usuario, N.TAMANOS.celular);
      await listo(p);
      await N.abrir(p);
      await new Promise((r) => setTimeout(r, 2500));
      await p.close();
    }
    const usada = (await N.entrar(contexto, sitio.url, usuario, N.TAMANOS.celular)).pagina;
    await listo(usada);
    await medir(usada, 'ya usada varias veces', usuario);
    await contexto.close();
    if (modo !== 'nueva') continue;
    // Con React ya guardado pero sin la foto del día: la primera apertura de cada mañana.
    const manana = await chrome.createBrowserContext();
    const p = (await N.entrar(manana, sitio.url, usuario, N.TAMANOS.celular)).pagina;
    await listo(p);
    await N.guardarReact(p);
    await medir(p, 'primera del día', usuario);
    await manana.close();
  }
}
await chrome.close();
sitio.cerrar();
const mediana = (l) => l.toSorted((a, b) => a - b)[Math.floor((l.length - 1) / 2)];
console.table(
  Object.fromEntries(
    Object.entries(medidas).map(([k, l]) => [
      k,
      Object.fromEntries(Object.keys(l[0]).map((c) => [
          c,
          c === 'pantalla' ? l.map((m) => m[c]).join() : mediana(l.map((m) => m[c])),
        ])),
    ])
  )
);
