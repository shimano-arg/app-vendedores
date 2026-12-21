// Plan de demanda: prueba de la pantalla en un navegador real, sin red.
//
//   node scripts/plan-demanda/pantalla.mjs [--capturas=carpeta]
//
// Sirve la app desde el disco y corta cualquier otra conexión: no puede tocar
// producción. Firebase y la función del servidor son falsos, con datos
// inventados. Termina en 1 si algún control falla. Usa Edge o Chrome instalado
// (variable BROWSER_PATH para indicar otro).
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const capturas = process.argv.find((a) => a.startsWith('--capturas='))?.slice(11);
if (capturas) mkdirSync(capturas, { recursive: true });
const navegador = [
  process.env.BROWSER_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
].find((r) => r && existsSync(r));
if (!navegador) throw new Error('No encontré un navegador: indicá BROWSER_PATH');

const ORIGEN = 'http://app.local';
const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
};

/** Corre dentro de la página, antes que la app. `flag` prende el interruptor. */
function simular(flag) {
  const mesSiguiente = (k) => {
    const d = new Date();
    const t = new Date(Date.UTC(d.getFullYear(), d.getMonth() + 1 + k, 1));
    return t.toISOString().slice(0, 7);
  };
  const MESES = Array.from({ length: 12 }, (_, k) => mesSiguiente(k));
  const atras = (m) => {
    const [a, mm] = m.split('-').map(Number);
    return `${a - 1}-${String(mm).padStart(2, '0')}`;
  };
  const PLAN = {
    'ART-1': { itemCode: 'ART-1', desc: 'REEL MODELO UNO 4000 <b>', meses: { [MESES[2]]: 5 }, referencia: { [atras(MESES[0])]: 7 }, stockLibre: 18, actualizadoAt: null },
    'ART-2': { itemCode: 'ART-2', desc: 'CAÑA MODELO DOS 2,10 M', meses: {}, referencia: {}, stockLibre: null, actualizadoAt: null },
  };
  const sim = { modo: 'ok', llamadas: [], plan: PLAN };
  window.__sim = sim;
  const error = (code) => Object.assign(new Error(code), { code: `functions/${code}` });
  const responder = (nombre, datos) => {
    sim.llamadas.push({ nombre, datos: JSON.parse(JSON.stringify(datos || {})) });
    if (nombre !== 'planDemandaCF') return {};
    if (sim.modo === 'denegado') throw error('permission-denied');
    const veTodo = ['admin', 'gerente'].includes(window.userRole);
    if (datos.accion === 'mio' && veTodo && sim.modo === 'sinVendedores')
      return { hoy: '2026-12-20', meses: MESES, puedeEditar: false, vendorKey: '', vendedores: [], cargados: {}, articulos: [], referenciaAl: null };
    if (datos.accion === 'mio')
      return {
        hoy: '2026-12-20',
        meses: MESES,
        puedeEditar: !veTodo,
        vendorKey: veTodo ? datos.vendorKey || 'VENDEDOR_UNO' : 'VENDEDOR_UNO',
        ...(veTodo ? { vendedores: ['VENDEDOR_DOS', 'VENDEDOR_UNO'], cargados: { VENDEDOR_DOS: 0, VENDEDOR_UNO: 2 } } : {}),
        articulos: Object.values(PLAN),
        referenciaAl: Date.now(),
      };
    if (datos.accion === 'guardarCelda') {
      PLAN[datos.itemCode].meses[datos.mes] = datos.cantidad;
      return { ok: true, actualizadoAt: Date.now() };
    }
    if (datos.accion === 'agregar') {
      const a = { itemCode: datos.itemCode, desc: 'NUEVO', meses: {}, referencia: {}, stockLibre: 3, actualizadoAt: null };
      PLAN[datos.itemCode] = a;
      return a;
    }
    if (datos.accion === 'quitar') {
      delete PLAN[datos.itemCode];
      return { ok: true };
    }
    return {};
  };
  const DOCS = { 'app_config/feature_flags': { plan_demanda_enabled: flag } };
  sim.docs = DOCS;
  const foto = (ruta) => ({ exists: ruta in DOCS, id: ruta, data: () => DOCS[ruta], docs: [], empty: true, size: 0, forEach() {}, docChanges: () => [], metadata: {} });
  const ref = (ruta) => ({
    id: ruta,
    doc: (id) => ref(ruta ? `${ruta}/${id}` : id),
    collection: (id) => ref(ruta ? `${ruta}/${id}` : id),
    ...Object.fromEntries(['where', 'orderBy', 'limit', 'startAfter', 'withConverter'].map((m) => [m, () => ref(ruta)])),
    get: async () => foto(ruta),
    set: async (d) => {
      DOCS[ruta] = { ...DOCS[ruta], ...d };
    },
    update: async () => {},
    add: async () => ({ id: 'x' }),
    onSnapshot: () => () => {},
  });
  const nada = new Proxy(function () {}, {
    get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => 0 : k === 'prototype' ? t.prototype : nada),
    apply: () => nada,
    construct: () => nada,
  });
  const db = Object.assign(ref(''), { settings() {}, enablePersistence: async () => {}, batch: () => nada, runTransaction: async () => {} });
  // Demoras por llamada (sim.demoras): permiten que dos guardados se crucen.
  sim.enVuelo = 0;
  sim.maxEnVuelo = 0;
  const funciones = {
    httpsCallable: (n) => async (d) => {
      sim.enVuelo++;
      sim.maxEnVuelo = Math.max(sim.maxEnVuelo, sim.enVuelo);
      try {
        const ms = sim.demoras?.shift() ?? 0;
        if (ms) await new Promise((ok) => setTimeout(ok, ms));
        return { data: responder(n, d) };
      } finally {
        sim.enVuelo--;
      }
    },
  };
  window.firebase = {
    initializeApp: () => nada,
    app: () => ({ functions: () => funciones }),
    functions: () => funciones,
    appCheck: () => nada,
    storage: () => nada,
    firestore: Object.assign(() => db, { FieldValue: nada, Timestamp: nada, FieldPath: nada, CACHE_SIZE_UNLIMITED: -1 }),
    auth: Object.assign(() => ({ onAuthStateChanged() {}, getRedirectResult: async () => ({}), setPersistence: async () => {}, currentUser: null }), {
      GoogleAuthProvider: function () {},
      Auth: { Persistence: {} },
    }),
  };
  window.L = nada;
  window.__FIREBASE_CONFIG__ = {};
}


const fallas = [];
const controlar = (ok, texto) => {
  console.log(`${ok ? '  ok   ' : '  FALLA'} ${texto}`);
  if (!ok) fallas.push(texto);
};

const browser = await puppeteer.launch({ executablePath: navegador, headless: true });
const externas = new Set();

async function abrirApp({ ancho, alto, movil, rol, vendedor, flag = true }) {
  const page = await browser.newPage();
  await page.setViewport({ width: ancho, height: alto, isMobile: movil, hasTouch: movil });
  await page.setRequestInterception(true);
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol === 'data:' || u.protocol === 'blob:') return r.continue();
    if (u.origin !== ORIGEN) {
      externas.add(u.hostname);
      return r.abort();
    }
    const ruta = normalize(join(RAIZ, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname)));
    if (!ruta.startsWith(RAIZ) || !existsSync(ruta)) return r.respond({ status: 404, body: '' });
    return r.respond({ contentType: TIPOS[extname(ruta)] || 'application/octet-stream', body: readFileSync(ruta) });
  });
  page.errores = [];
  page.on('pageerror', (e) => page.errores.push(String(e?.message || e)));
  await page.evaluateOnNewDocument(simular, flag);
  await page.goto(`${ORIGEN}/`, { waitUntil: 'load' });
  await page.evaluate(
    ({ rol, vendedor }) => {
      // Sin ingreso real: se entra directo con un usuario inventado.
      window.currentUser = { uid: 'u-prueba', email: 'prueba@example.com' };
      window.userRole = rol;
      window.assignedVendor = vendedor;
      window.getMonthlyTargetArs = () => 10000000;
      document.head.insertAdjacentHTML(
        'beforeend',
        '<style>#splash, .auth-overlay { display: none !important; }</style>'
      );
      try {
        window.applyRolePermissions();
      } catch (e) {
        window.__permisos = String(e);
      }
    },
    { rol, vendedor }
  );
  await new Promise((ok) => setTimeout(ok, 500));
  // Visible de verdad: en pantalla y sin nada encima (la carga tapaba el botón).
  page.visible = (sel) =>
    page
      .$eval(sel, (e) => {
        const r = e.getBoundingClientRect();
        if (!r.width || !r.height) return false;
        const arriba = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return !!arriba && e.contains(arriba);
      })
      .catch(() => false);
  page.texto = (sel) => page.$eval(sel, (e) => e.innerText).catch(() => '');
  page.foto = (nombre) => capturas && page.screenshot({ path: join(capturas, `${nombre}.png`) });
  return page;
}

const espera = (page, sel) => page.waitForSelector(sel, { visible: true, timeout: 8000 });
const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));
const guardados = (page) =>
  page.evaluate(() => window.__sim.llamadas.filter((l) => l.datos.accion === 'guardarCelda').map((l) => l.datos));
/** Escribe en una celda como lo haría una persona: borra y teclea. */
const escribir = async (page, sel, texto) => {
  await page.click(sel);
  await page.$eval(sel, (e) => e.select());
  await page.keyboard.press('Backspace');
  if (texto) await page.type(sel, texto);
};
const abrirPlan = async (page, movil) => {
  if (movil) {
    await espera(page, '[data-m-acceso="planDemanda"]');
    await page.foto('celular-0-inicio');
    await page.click('[data-m-acceso="planDemanda"]');
  } else {
    await page.click('#plan-demanda-btn');
  }
  await espera(page, '.pd-tarjeta');
  await dormir(300);
};

try {
  console.log('\ncomputadora, vendedor');
  const apagado = await abrirApp({ ancho: 1440, alto: 900, movil: false, rol: 'vendedor', vendedor: 'Vendedor Uno', flag: false });
  const seVeApagado = await apagado.visible('#plan-demanda-btn');
  await apagado.close();
  const page = await abrirApp({ ancho: 1440, alto: 900, movil: false, rol: 'vendedor', vendedor: 'Vendedor Uno' });
  controlar((await page.visible('#plan-demanda-btn')) && !seVeApagado, '1. el botón se ve, y con el interruptor apagado no');

  await abrirPlan(page, false);
  const meses = await page.evaluate(() => window.__sim.llamadas.find((l) => l.datos.accion === 'mio') && [...document.querySelectorAll('.pd-tarjeta[data-item="ART-1"] input.pd-celda')].map((e) => e.dataset.mes));
  const esperados = await page.evaluate(() => {
    const d = new Date();
    return new Date(Date.UTC(d.getFullYear(), d.getMonth() + 1, 1)).toISOString().slice(0, 7);
  });
  controlar((await page.$$('.pd-tarjeta')).length === 2 && meses?.length === 12 && meses[0] === esperados, '2. muestra los 2 artículos con 12 meses desde el mes siguiente');
  controlar((await page.texto('#pd-cuerpo')).includes('MODELO UNO 4000 <b>'), '   los textos se muestran tal cual, sin interpretarse');
  controlar((await page.texto('.pd-tarjeta[data-item="ART-1"]')).includes('Libre hoy: 18'), '   muestra el stock libre de hoy');
  controlar((await page.texto('.pd-ayuda')).includes('querés tener disponibles para vender') && !(await page.texto('#pd-cuerpo')).includes('pensás vender'), '   explica que se carga lo que se quiere tener disponible para vender');
  await page.foto('computadora-1-grilla');

  const celda = (mes) => `.pd-tarjeta[data-item="ART-2"] input.pd-celda[data-mes="${mes}"]`;
  const m0 = meses?.[0];
  const m1 = meses?.[1];
  await escribir(page, celda(m0), '30');
  await dormir(1300);
  let g = await guardados(page);
  controlar(g.length === 1 && g[0].itemCode === 'ART-2' && g[0].mes === m0 && g[0].cantidad === 30 && (await page.texto('#pd-estado')).includes('✓ Guardado'), '3. guarda solo, una vez, y dice "✓ Guardado"');

  await escribir(page, celda(m1), '3');
  await dormir(300);
  await page.type(celda(m1), '0');
  await dormir(300);
  await page.type(celda(m1), '0');
  await dormir(1300);
  g = await guardados(page);
  controlar(g.length === 2 && g[1].cantidad === 300 && g[1].mes === m1, '4. escribir rápido manda una sola vez, con el último valor');

  await escribir(page, celda(m1), '1.5');
  await dormir(1300);
  g = await guardados(page);
  const roja = await page.$eval(celda(m1), (e) => e.classList.contains('pd-mal'));
  controlar(g.length === 2 && roja && (await page.texto('.pd-tarjeta[data-item="ART-2"]')).includes('Poné un número entero'), '5. un valor raro no se manda, la celda queda en rojo con el mensaje');
  await page.foto('computadora-2-error-celda');

  await escribir(page, celda(m1), '');
  await dormir(1300);
  // Dos guardados de la misma casilla: el primero tarda, el segundo no.
  await page.evaluate(() => {
    window.__sim.maxEnVuelo = 0;
    window.__sim.demoras = [2500, 100];
  });
  const m4 = meses[4];
  await escribir(page, celda(m4), '5');
  await dormir(1200);
  await escribir(page, celda(m4), '7');
  await dormir(4500);
  const cruce = await page.evaluate(
    (mes) => ({ max: window.__sim.maxEnVuelo, valor: window.__sim.plan['ART-2'].meses[mes] }),
    m4
  );
  controlar(cruce.max <= 1 && cruce.valor === 7 && (await page.texto('#pd-estado')).includes('✓ Guardado'), '9. dos guardados seguidos de una casilla llegan en orden y gana el último');

  // Escribir en una tarjeta y quitar otra enseguida no borra lo escrito.
  const m5 = meses[5];
  const celdaUno = `.pd-tarjeta[data-item="ART-1"] input.pd-celda[data-mes="${m5}"]`;
  await escribir(page, celdaUno, '4');
  await page.click('.pd-tarjeta[data-item="ART-2"] [data-pd="quitar"]');
  await dormir(1500);
  const sigue = await page.$eval(celdaUno, (e) => e.value).catch(() => '');
  const guardo = await page.evaluate((mes) => window.__sim.plan['ART-1'].meses[mes], m5);
  controlar(sigue === '4' && guardo === 4, '10. quitar un artículo no borra lo que se estaba escribiendo en otro');

  await page.evaluate(() => {
    window.__sim.modo = 'denegado';
  });
  await escribir(page, `.pd-tarjeta[data-item="ART-1"] input.pd-celda[data-mes="${meses[3]}"]`, '9');
  await dormir(1300);
  controlar((await page.texto('#pd-cuerpo')).includes('La sección está apagada por ahora'), '6. si el servidor lo rechaza, dice que la sección está apagada');
  const propios = page.errores.filter((e) => /pd-|plan.?demanda/i.test(e));
  controlar(propios.length === 0, `   sin errores de la sección${propios.length ? `: ${propios[0]}` : ''}`);
  const claves = await page.evaluate(() => window.__sim.llamadas.filter((l) => l.nombre === 'planDemandaCF').map((l) => Object.keys(l.datos).sort().join()));
  controlar(claves.every((k) => ['accion', 'accion,itemCode', 'accion,cantidad,itemCode,mes'].includes(k)), '   no manda rol ni vendedor al servidor');
  await page.close();

  console.log('\ncelular, vendedor');
  const cel = await abrirApp({ ancho: 390, alto: 844, movil: true, rol: 'vendedor', vendedor: 'Vendedor Uno' });
  await abrirPlan(cel, true);
  const ancho = await cel.evaluate(() => document.documentElement.scrollWidth);
  const cuerpo = await cel.evaluate(() => {
    const c = document.getElementById('pd-cuerpo');
    const r = c.getBoundingClientRect();
    return r.right <= innerWidth + 1 && r.left >= -1;
  });
  // Una casilla se distingue de la tarjeta: tiene borde o un fondo distinto.
  const seDistingue = await cel.$eval('input.pd-celda', (e) => {
    const s = getComputedStyle(e);
    const fondo = getComputedStyle(e.closest('.pd-tarjeta')).backgroundColor;
    return parseFloat(s.borderTopWidth) > 0 || s.backgroundColor !== fondo;
  });
  controlar(ancho <= 390 && cuerpo && seDistingue, '7. en el celular nada se sale de la pantalla, las casillas se ven y el acceso está en Inicio');
  await cel.foto('celular-1-grilla');
  await cel.close();

  console.log('\ngerencia');
  const jefe = await abrirApp({ ancho: 1440, alto: 900, movil: false, rol: 'gerente', vendedor: null });
  await abrirPlan(jefe, false);
  const selector = await jefe.visible('#pd-vendedor');
  const deshabilitadas = await jefe.$$eval('input.pd-celda', (es) => es.length > 0 && es.every((e) => e.disabled));
  await jefe.select('#pd-vendedor', 'VENDEDOR_DOS');
  await dormir(500);
  const pidio = await jefe.evaluate(() => window.__sim.llamadas.some((l) => l.datos.accion === 'mio' && l.datos.vendorKey === 'VENDEDOR_DOS'));
  const sinGuardar = (await guardados(jefe)).length === 0;
  controlar(selector && deshabilitadas && pidio && sinGuardar && (await jefe.texto('#pd-cuerpo')).includes('Solo lectura'), '8. gerencia elige vendedor y ve en solo lectura, sin guardar');
  await jefe.foto('computadora-3-gerencia');
  const opciones = await jefe.$$eval('#pd-vendedor option', (os) => os.map((o) => o.textContent.trim()));
  await jefe.evaluate(() => {
    window.__sim.modo = 'sinVendedores';
    return window.openPlanDemanda();
  });
  await dormir(500);
  const sinSelector = !(await jefe.$('#pd-vendedor'));
  const textoVacio = await jefe.texto('#pd-cuerpo');
  controlar(
    opciones.includes('VENDEDOR UNO (2)') && opciones.includes('VENDEDOR DOS (0)') && sinSelector &&
      textoVacio.includes('Todavía no hay vendedores habilitados') && !textoVacio.includes('Este vendedor todavía no cargó'),
    '11. compras ve a todos los vendedores con cuántos artículos cargó cada uno, y sin vendedores lo dice'
  );
  await jefe.close();
} finally {
  await browser.close();
}
console.log(`\nconexiones externas cortadas: ${[...externas].join(', ') || 'ninguna'}`);
const total = 10;
const malos = new Set(fallas.map((f) => f.match(/^(\d+)\./)?.[1] || 'extra'));
console.log(`Pantalla: ${total - [...malos].filter((x) => x !== 'extra').length} de ${total} bien`);
if (fallas.length) {
  console.error(`GATE: FALLÓ (${fallas.length})`);
  process.exit(1);
}
console.log('GATE: OK');
