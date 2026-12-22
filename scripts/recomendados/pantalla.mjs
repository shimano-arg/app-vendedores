// Pedidos recomendados: prueba de la pantalla en un navegador real, sin red.
//
//   node scripts/recomendados/pantalla.mjs [--capturas=carpeta]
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

/** Corre dentro de la página, antes que la app. */
function simular() {
  const linea = (sku, desc, cantidad, precio, motivo) => ({
    sku,
    desc,
    cantidad,
    precio,
    importe: cantidad * precio,
    motivo,
    libre: 40,
  });
  const LINEAS = [
    linea('ART-1', 'REEL MODELO UNO 4000 FG', 4, 53000, 'Lo llevan 6 casas de la zona'),
    linea('ART-2', 'REEL MODELO DOS 2500', 10, 31000, 'Lo compró 2 veces y hace 2 meses que no lleva'),
    linea('ART-3', 'CAÑA MODELO TRES 6\'6" 8-17 LB 2 TRAMOS CASTING <b>', 15, 22000, 'Lo llevan 5 casas de la zona'),
    linea('ART-4', 'MOCHILA MODELO CUATRO GRANDE', 4, 106000, 'Lo llevan 5 casas de la zona'),
  ];
  const total = LINEAS.reduce((s, l) => s + l.importe, 0);
  const TODOS = Array.from({ length: 24 }, (_, i) => ({
    cardCode: `C${i + 1}`,
    nombre: i === 1 ? 'CASA DE PESCA CON UN NOMBRE LARGO DE VERDAD PARA PROBAR' : `CASA EJEMPLO ${i + 1}`,
    razonSocial: '',
    localidad: 'Localidad de Prueba',
    provincia: 'Provincia',
    vendedor: i % 3 === 2 ? 'BETO' : 'ANA',
    clienteNuevo: i % 5 === 1,
    // Uno nuevo de cada cinco; otro de cada cinco no tiene nada en la zona.
    historial: i % 5 === 1 ? null : { total: total + i * 10000, articulos: 4, orden: null },
    zona: i % 5 === 2 ? null : { total: 480000, articulos: 2, orden: null },
  }));
  const sim = { modo: 'ok', llamadas: [] };
  window.__sim = sim;
  sim.olvidarEnvios = () => {
    for (const p of TODOS) for (const x of [p.historial, p.zona]) if (x) x.orden = null;
  };
  const error = (code) => Object.assign(new Error(code), { code: `functions/${code}` });
  const responder = (nombre, datos) => {
    sim.llamadas.push({ nombre, datos });
    if (nombre === 'pedidosDelMesCF') return { kpis: { ars: 4000000 } };
    if (nombre !== 'pedidosRecomendadosCF') return {};
    if (sim.modo === 'error') throw error('internal');
    const mios = window.userRole === 'vendedor' ? (p) => p.vendedor === window.assignedVendor : () => true;
    if (datos.accion === 'lista') {
      const pedidos = sim.modo === 'vacio' ? [] : TODOS.filter(mios);
      return { calculadoAt: new Date().toISOString(), pedidos };
    }
    if (datos.accion === 'resumen') {
      const enviados = TODOS.filter((x) => x.historial?.orden || x.zona?.orden).length;
      return { enviados, montoEnviado: enviados * total, pedidosFacturados: 1, facturado: 1500000, totalDelMes: 40000000 };
    }
    const p = TODOS.find((x) => x.cardCode === datos.cardCode && mios(x));
    if (!p?.[datos.tipo]) throw error('not-found');
    if (datos.accion === 'enviar') {
      if (sim.modo === 'ok') {
        p[datos.tipo].orden = '801';
        return { ok: true, orden: '801', sumado: false };
      }
      if (sim.modo === 'cruzado') return { ok: false, mensaje: 'El cliente ya pidió alguno de estos artículos.' };
    }
    const lineas = sim.modo === 'agotado' ? [] : sim.modo === 'poco' || datos.tipo === 'zona' ? LINEAS.slice(0, 2) : LINEAS;
    return {
      ...p,
      razonSocial: 'RAZÓN DE EJEMPLO',
      texto: ['El Modelo Uno 4000 ya se trabaja en la zona.', 'Buen momento para reponer el Modelo Dos 2500.'],
      lineas,
      total: lineas.reduce((s, l) => s + l.importe, 0),
      minimoArs: 1000000,
      minimoArticulos: 3,
      bajoElMinimo: lineas.length < 4,
      bajoPorStock: ['poco', 'agotado'].includes(sim.modo),
      orden: p[datos.tipo].orden,
      stockEnVivo: true,
      cambio: datos.accion === 'enviar',
    };
  };

  const DOCS = {
    'app_config/feature_flags': { pedidos_recomendados_enabled: true },
    'app_config/recomendados_config': { pilotos: ['ANA'] },
  };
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
  const funciones = { httpsCallable: (n) => async (d) => ({ data: responder(n, d) }) };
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

async function abrirApp({ ancho, alto, movil, rol, vendedor }) {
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
  await page.evaluateOnNewDocument(simular);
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
/** Nada se sale de la pantalla a lo ancho ni se corta. */
const desborde = (page) =>
  page.evaluate(() => {
    const c = document.getElementById('rec-cuerpo');
    const r = c.getBoundingClientRect();
    return c.scrollWidth > c.clientWidth + 1 || r.right > innerWidth + 1 || r.left < -1;
  });

const HISTORIAL = '.rec-fila [data-tipo="historial"]';
const ZONA = '.rec-fila [data-tipo="zona"]';

async function recorrer(nombre, medidas) {
  console.log(`\n${nombre}`);
  const page = await abrirApp({ ...medidas, rol: 'vendedor', vendedor: 'ANA' });
  if (medidas.movil) {
    await espera(page, '[data-m-acceso="recomendados"]');
    await page.foto(`${nombre}-0-inicio`);
    await page.click('[data-m-acceso="recomendados"]');
  } else {
    controlar(await page.visible('#pedidos-recomendados-btn'), 'el botón se ve');
    const pegado = await page.evaluate(() => {
      const a = document.getElementById('pedidos-mes-btn').getBoundingClientRect();
      const b = document.getElementById('pedidos-recomendados-btn').getBoundingClientRect();
      return { alLado: b.width > 0 && Math.abs(a.top - b.top) < 2 && b.left >= a.right && b.left - a.right < 30, alto: b.height > 0 && Math.abs(a.height - b.height) < 2 };
    });
    controlar(pegado.alLado, 'está al costado de "Pedidos del mes"');
    controlar(pegado.alto, 'tiene el mismo alto que "Pedidos del mes"');
    await page.foto(`${nombre}-0-inicio`);
    await page.click('#pedidos-recomendados-btn');
  }
  await espera(page, '.rec-fila');
  await new Promise((ok) => setTimeout(ok, 600));
  controlar((await page.$$('.rec-fila')).length === 16, 'la lista trae los 16 clientes de la vendedora');
  controlar(!(await page.texto('#rec-cuerpo')).includes('BETO'), 'no aparece la cartera de otro');
  controlar((await page.texto('#rec-objetivo')).includes('$ 6.000.000'), 'muestra lo que falta para el objetivo');
  controlar(!(await desborde(page)), 'la lista entra a lo ancho');
  controlar(
    await page.evaluate(() => {
      const f = [...document.querySelectorAll('.rec-fila')];
      const nuevas = f.filter((x) => x.innerText.includes('Cliente nuevo'));
      return f.every((x) => x.querySelectorAll('.rec-opcion').length === 2) && nuevas.length > 0 && nuevas.every((x) => { const b = x.querySelector('.rec-opcion'); return b.disabled && b.innerText.includes('Sin compras desde julio'); });
    }),
    'cada cliente tiene dos opciones, y sin compras la de historial está deshabilitada'
  );
  await page.foto(`${nombre}-1-lista`);

  await page.type('#rec-q', 'ejemplo 10');
  controlar((await page.$$('.rec-fila')).length === 1, 'el buscador filtra');
  controlar(await page.$eval('#rec-q', (e) => e === document.activeElement), 'el buscador no pierde el foco');

  await page.click(ZONA);
  await page.waitForFunction(() => document.getElementById('rec-cuerpo').innerText.includes('Es un pedido chico'), { timeout: 5000 }).catch(() => {});
  controlar((await page.texto('#rec-cuerpo')).includes('no llega a $ 1.000.000'), 'el de zona se abre y avisa que es chico');
  controlar(!!(await page.$('[data-rec="enviar"]')), 'y se puede enviar igual');
  await page.foto(`${nombre}-1b-zona`);
  await page.click('#rec-volver');
  await page.click(HISTORIAL);
  await espera(page, '.rec-lineas li');
  const detalle = await page.texto('#rec-cuerpo');
  controlar((await page.$$('.rec-lineas li')).length === 4, 'el pedido trae sus artículos');
  controlar(detalle.includes('$ 1.276.000') && detalle.includes('no quedan reservados'), 'muestra el total y que no reserva');
  controlar(detalle.includes('CASTING <b>'), 'los textos se muestran tal cual, sin interpretarse');
  controlar(!(await desborde(page)), 'el pedido entra a lo ancho');
  await page.foto(`${nombre}-2-pedido`);

  const ENVIAR = '[data-rec="enviar"]';
  const alEnviar = async (modo, contiene) => {
    await page.evaluate((m) => {
      window.__sim.modo = m;
    }, modo);
    await page.click(ENVIAR);
    await page.waitForFunction((t) => document.getElementById('rec-cuerpo').innerText.includes(t), { timeout: 5000 }, contiene).catch(() => {});
    return (await page.texto('#rec-cuerpo')).includes(contiene);
  };
  controlar((await page.texto(ENVIAR)) === 'Enviar pedido a la lista de espera', 'está el botón para enviar a la lista de espera');
  controlar(!detalle.includes('Compartir'), 'ya no está "Compartir con el cliente"');
  await page.$eval(ENVIAR, (e) => e.scrollIntoView());
  controlar(await page.visible(ENVIAR), 'el botón se puede tocar');
  controlar(await alEnviar('error', 'no se duplica'), 'sin señal: lo explica y deja reintentar');
  controlar(await alEnviar('cruzado', 'ya pidió alguno'), 'si el servidor no lo acepta, dice por qué');
  controlar(await alEnviar('poco', 'El stock cambió recién'), 'si cambió el stock, avisa antes de enviar');
  controlar((await page.$$('.rec-lineas li')).length === 2, 'y muestra cómo quedó');
  await page.foto(`${nombre}-2b-cambio`);
  controlar(await alEnviar('ok', 'como orden 801'), 'al enviar dice en qué orden quedó');
  controlar(!(await page.$(ENVIAR)), 'y no se puede enviar otra vez');
  controlar(!(await desborde(page)), 'el aviso entra a lo ancho');
  await page.foto(`${nombre}-2c-enviado`);

  if (medidas.movil) await page.evaluate(() => history.back());
  else await page.click('#rec-volver');
  await espera(page, '.rec-fila');
  controlar(!(await page.$('#rec-volver')), 'volver lleva a la lista');
  controlar((await page.$eval('#rec-q', (e) => e.value)) === 'ejemplo 10', 'y conserva la búsqueda');
  controlar((await page.texto('.rec-fila')).includes('Orden 801'), 'la lista marca el que ya se envió');
  controlar(!(await page.$('.rec-medicion')), 'el resumen no le aparece a un vendedor');
  controlar(!(await page.texto(ZONA)).includes('Orden'), 'y el otro pedido sigue disponible');
  await page.foto(`${nombre}-2d-lista-enviado`);
  await page.click(HISTORIAL);
  await espera(page, '.rec-listo');
  controlar(!(await page.$(ENVIAR)), 'al reabrirlo sigue como enviado');
  await page.click('#rec-volver');
  await page.evaluate(() => window.__sim.olvidarEnvios());

  for (const [modo, contiene] of [['poco', 'el pedido bajó a'], ['agotado', 'ya no tienen stock'], ['error', 'Reintentar']]) {
    await page.evaluate((m) => {
      window.__sim.modo = m;
    }, modo);
    await page.click(HISTORIAL);
    await page.waitForFunction((t) => document.getElementById('rec-cuerpo').innerText.includes(t), { timeout: 5000 }, contiene).catch(() => {});
    controlar((await page.texto('#rec-cuerpo')).includes(contiene), `caso "${modo}": lo explica`);
    await page.foto(`${nombre}-3-${modo}`);
    if (modo !== 'error') await page.click('#rec-volver');
  }
  await page.evaluate(() => {
    window.__sim.modo = 'ok';
  });
  await page.click('[data-rec="reintentar"]');
  await espera(page, '.rec-lineas li');
  controlar(true, 'Reintentar recupera el pedido');

  await page.click('#pedidos-recomendados-modal .modal-close');
  controlar(!(await page.visible('#rec-cuerpo')), 'se cierra');
  await page.evaluate(() => {
    window.__sim.modo = 'vacio';
    window.openPedidosRecomendados();
  });
  await page.waitForFunction(() => document.getElementById('rec-cuerpo').innerText.includes('Todavía no hay'), { timeout: 5000 }).catch(() => {});
  controlar((await page.texto('#rec-cuerpo')).includes('Todavía no hay'), 'sin pedidos: lo explica');

  const propios = page.errores.filter((e) => /rec-|recomendad/i.test(e));
  controlar(propios.length === 0, `sin errores de la sección${propios.length ? `: ${propios[0]}` : ''}`);
  const enviado = await page.evaluate(() => window.__sim.llamadas.filter((l) => l.nombre === 'pedidosRecomendadosCF').map((l) => Object.keys(l.datos).join()));
  controlar(enviado.length > 0 && enviado.every((k) => ['accion', 'accion,cardCode,tipo', 'accion,cardCode,tipo,total'].includes(k)), 'no manda rol ni vendedor al servidor');
  await page.close();
}

try {
  await recorrer('computadora', { ancho: 1440, alto: 900, movil: false });
  await recorrer('celular', { ancho: 390, alto: 844, movil: true });

  console.log('\npermisos');
  const otro = await abrirApp({ ancho: 1440, alto: 900, movil: false, rol: 'vendedor', vendedor: 'BETO' });
  controlar(!(await otro.visible('#pedidos-recomendados-btn')), 'un vendedor fuera de la prueba no ve el botón');
  controlar(await otro.visible('#pedidos-mes-btn'), 'y sigue viendo "Pedidos del mes"');
  await otro.close();

  const jefe = await abrirApp({ ancho: 1440, alto: 900, movil: false, rol: 'gerente', vendedor: null });
  await jefe.click('#pedidos-recomendados-btn');
  await espera(jefe, '#rec-vendedor');
  await jefe.select('#rec-vendedor', 'BETO');
  controlar((await jefe.$$('.rec-fila')).length === 8, 'gerencia ve todo y filtra por vendedor');
  controlar((await jefe.texto('#rec-cuantos')) === '8 clientes', 'el contador acompaña al filtro');
  await espera(jefe, '.rec-medicion');
  controlar((await jefe.texto('.rec-medicion')).includes('$ 1.500.000'), 'gerencia ve lo enviado y lo facturado');
  await jefe.foto('gerencia');

  console.log('\nmarca en la lista de espera');
  await jefe.evaluate(() => {
    window.closePedidosRecomendados();
    const orden = (id, n, extra) => ({
      _id: id, clientName: `CASA EJEMPLO ${n}`, clientCardCode: `C${n}`, clientLocality: 'Prueba', clientProvince: 'Prueba', orderNumber: String(800 + n),
      createdAt: { toDate: () => new Date() },
      items: [{ code: 'ART-1', desc: 'REEL MODELO UNO', qty: 4 }, { code: 'ART-9', desc: 'OTRO', qty: 1 }],
      ...extra,
    });
    revisionWaitlist = [orden('w1', 1, { recomendados: [{ recId: 'r', sku: 'ART-1', qty: 4 }] }), orden('w2', 2, {})];
    _renderWaitlistRows();
  });
  const marcadas = await jefe.$$eval('#waitlist-rows .waitlist-item', (es) => es.map((e) => !!e.querySelector('.chip-recomendado')));
  controlar(marcadas.join() === 'true,false', 'la lista de espera marca solo la recomendada');
  await jefe.evaluate(() => window.openWaitlistCardModal('w1'));
  await espera(jefe, '#wcard-rows .badge-recomendado').catch(() => {});
  controlar((await jefe.$$('#wcard-rows .badge-recomendado')).length === 1, 'la orden abierta marca solo el artículo recomendado');
  controlar(await jefe.visible('#wcard-rows .badge-recomendado'), 'y la marca se ve');
  await jefe.foto('orden-en-espera');
  await jefe.evaluate(() => {
    document.getElementById('waitlist-card-modal').classList.remove('open');
  });
  await jefe.evaluate(async () => {
    window.__sim.docs['app_config/feature_flags'] = { pedidos_recomendados_enabled: false };
    await window.mostrarBotonRecomendados({ db: window.fbDb, rol: 'gerente', vendedor: null });
  });
  controlar((await jefe.$eval('#pedidos-recomendados-btn', (e) => e.style.display)) === 'none', 'con el interruptor apagado no aparece ni para gerencia');
  await jefe.close();
} finally {
  await browser.close();
}
console.log(`\nconexiones externas cortadas: ${[...externas].join(', ') || 'ninguna'}`);
if (fallas.length) {
  console.error(`GATE: FALLÓ (${fallas.length})`);
  process.exit(1);
}
console.log('GATE: OK');
