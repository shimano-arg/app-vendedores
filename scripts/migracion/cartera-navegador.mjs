// Apoyo de comparar-cartera.mjs y medir-cartera.mjs: sirve la app real contra
// los emuladores de Firebase (proyecto demo-*, datos inventados) y la abre en
// Chrome. Bloquea cualquier pedido a Google Cloud de verdad.
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import puppeteer from 'puppeteer-core';
import { fotoEsperada } from './foto-esperada.mjs';

export const PROYECTO = 'demo-app-vendedores';
const FS = 'http://127.0.0.1:8080';
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const DUENIO = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };
const TIPOS = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
};

const valor = (v) => {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number')
    return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(valor) } };
  if (typeof v === 'object') return { mapValue: { fields: campos(v) } };
  return { stringValue: v };
};
const campos = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, valor(v)]));

export async function sembrar(ruta, datos) {
  const url = `${FS}/v1/projects/${PROYECTO}/databases/(default)/documents/${ruta.split('/').map(encodeURIComponent).join('/')}`;
  const r = await fetch(url, {
    method: 'PATCH',
    headers: DUENIO,
    body: JSON.stringify({ fields: campos(datos) }),
  });
  if (!r.ok) throw new Error(`sembrar ${ruta}: ${r.status}`);
}

const VENDEDORES = [
  'FEDERICO CASTELANELLI',
  'GONZALO DE LA ROSA',
  'IOANNIS PALKOUDAKIS',
  'MAURICIO GIL',
  'PACHI',
  'SANTIAGO ESTEBAN',
  'NO ELEGIBLE',
];

/** Clientes inventados, siempre los mismos, con todos los casos raros. */
function clientes(cuantos, semilla) {
  const fecha = (dias) => new Date(Date.now() - dias * 86_400_000).toISOString().slice(0, 10);
  return Array.from({ length: cuantos }, (_, i) => {
    const n = i * 37 + semilla * 11;
    const visita = i % 6 === 0 ? null : n % 75;
    const compra = i % 9 === 0 ? null : n % 200;
    return {
      clientId: null,
      cardCode: i % 10 === 0 ? null : `C${String(1000 + i)}`,
      clientName: i === 7 ? null : `Cliente Inventado ${semilla}-${String(i).padStart(2, '0')}`,
      provincia: i % 11 === 0 ? null : ['Provincia Norte', 'Provincia Sur'][i % 2],
      localidad: i % 13 === 0 ? null : `Localidad ${i % 5}`,
      cliTipo: ['P', 'A', 'B', 'C', 'D', null][i % 6],
      ultimaVisitaPresencial: visita === null ? null : fecha(visita),
      diasSinVisitaPresencial: visita,
      ultimoContacto: i % 4 === 0 ? null : fecha(n % 40),
      diasSinContacto: i % 4 === 0 ? null : n % 40,
      ultimaCompra: compra === null ? null : fecha(compra),
      diasSinCompra: compra,
      facturado12M: i % 9 === 0 ? 0 : (n * 7919.37) % 9_000_000,
      deudaAbierta: i % 5 === 0 ? 0 : i % 7 === 0 ? -(n * 311) : (n * 991.5) % 700_000,
    };
  });
}
const contar = (cs) => {
  const c = (f) => cs.filter(f).length;
  return {
    total: cs.length,
    baseActiva90d: c((x) => x.diasSinCompra !== null && x.diasSinCompra <= 90),
    dormidosVisita30d: c((x) => x.diasSinVisitaPresencial > 30),
    dormidosCompra90d: c((x) => x.diasSinCompra > 90),
    nuncaVisitados: c((x) => x.ultimaVisitaPresencial === null),
    nuncaCompraron: c((x) => x.ultimaCompra === null),
  };
};

/** Usuarios y carteras de prueba. Devuelve los usuarios por nombre. */
export async function prepararDatos() {
  await fetch(
    `${FS}/emulator/v1/projects/${PROYECTO}/databases/(default)/documents`,
    { method: 'DELETE' }
  );
  const roles = {
    admin: { role: 'admin' },
    vendedor: { role: 'vendedor', vendor: 'GONZALO DE LA ROSA' },
    sinfoto: { role: 'vendedor', vendor: 'JONATHAN' },
    ajeno: { role: 'viewer' },
  };
  const usuarios = {};
  for (const [nombre, rol] of Object.entries(roles)) {
    const cuerpo = { email: `${nombre}@ejemplo.test`, password: 'clave-inventada' };
    const pedir = (accion) =>
      fetch(`${AUTH}/accounts:${accion}?key=falsa`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...cuerpo, returnSecureToken: true }),
      }).then((r) => r.json());
    const cuenta = await pedir('signUp').then((r) => (r.localId ? r : pedir('signInWithPassword')));
    usuarios[nombre] = { ...cuerpo, uid: cuenta.localId, ...rol };
    await sembrar(`roles/${cuenta.localId}`, rol);
  }
  const foto = fotoEsperada(new Date());
  await Promise.all(
    VENDEDORES.map((v, i) => {
      const cs = clientes(40 + i * 7, i + 1);
      return sembrar(`cartera_vendor/${v}`, {
        vendorKey: v,
        vendorNameDisplay: v,
        snapshotAt: `${foto}T07:00:12.000Z`,
        snapshotDate: foto,
        counts: contar(cs),
        clientes: cs,
      });
    })
  );
  return usuarios;
}

/** Sirve un sitio ya armado (build-pages-site.mjs) apuntado a los emuladores. */
export async function servir(dir) {
  /** Con `sitio.red` puesta, cada archivo tarda lo que tardaría en esa red. */
  const sitio = { red: null, pedidos: [] };
  const raiz = resolve(dir);
  const cambiar = (html, de, a) => {
    if (!html.includes(de)) throw new Error(`index.html cambió: falta ${de}`);
    return html.replace(de, a);
  };
  const guardados = new Map();
  const leer = (ruta) => {
    if (guardados.has(ruta)) return guardados.get(ruta);
    let cuerpo = readFileSync(join(raiz, ruta));
    if (ruta === 'index.html') {
      let h = cuerpo.toString('utf8');
      h = h.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '');
      // App Check usa reCAPTCHA real, que acá está bloqueado, y frena el inicio de sesión.
      h = cambiar(h, 'if (!firebase.appCheck) return;', 'return;');
      h = cambiar(
        h,
        'const fbAuth = firebase.auth();',
        "const fbAuth = firebase.auth(); fbAuth.useEmulator('http://127.0.0.1:9099', { disableWarnings: true });"
      );
      h = cambiar(
        h,
        'const fbDb = firebase.firestore();',
        "const fbDb = firebase.firestore(); fbDb.useEmulator('127.0.0.1', 8080);"
      );
      cuerpo = Buffer.from(h);
    }
    if (ruta === 'firebase-config-active.js') {
      cuerpo = Buffer.from(
        `window.__FIREBASE_CONFIG__ = ${JSON.stringify({ env: 'staging', apiKey: 'falsa', authDomain: 'localhost', projectId: PROYECTO, storageBucket: 'falso', messagingSenderId: '0', appId: '0' })};`
      );
    }
    const comprimir = /\.(html|js|css|json)$/.test(ruta);
    const r = { cuerpo: comprimir ? gzipSync(cuerpo) : cuerpo, comprimir };
    guardados.set(ruta, r);
    return r;
  };
  const servidor = createServer(async (req, res) => {
    const ruta = decodeURIComponent(req.url.split('?')[0]).slice(1) || 'index.html';
    if (ruta.includes('..') || !existsSync(join(raiz, ruta))) {
      res.writeHead(404).end();
      return;
    }
    const { cuerpo, comprimir } = leer(ruta);
    sitio.pedidos.push([ruta, cuerpo.length]);
    const { red } = sitio;
    if (red) {
      await new Promise((r) => setTimeout(r, red.latency + (cuerpo.length / red.download) * 1000));
    }
    res.writeHead(200, {
      'Content-Type': TIPOS[extname(ruta)] || 'application/octet-stream',
      'Cache-Control': 'max-age=600',
      ...(comprimir && { 'Content-Encoding': 'gzip' }),
    });
    res.end(cuerpo);
  });
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  return Object.assign(sitio, {
    url: `http://127.0.0.1:${servidor.address().port}/`,
    cerrar: () => servidor.close(),
  });
}

export const abrirChrome = () =>
  puppeteer.launch({
    executablePath:
      process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
    args: ['--force-device-scale-factor=1', '--font-render-hinting=none', '--hide-scrollbars', '--disable-gpu', '--disable-partial-raster', '--disable-skia-runtime-opts', '--force-color-profile=srgb', '--disable-lcd-text'],
  });

const PERMITIDOS = /^(http:\/\/127\.0\.0\.1|data:|blob:|https:\/\/(www\.gstatic\.com|cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|unpkg\.com)\/)/;

export const TAMANOS = {
  computadora: { width: 1366, height: 850 },
  celular: { width: 390, height: 844, isMobile: true, hasTouch: true },
};

/** Página con la app cargada, la sesión iniciada y el resto de la app escondido. */
export async function entrar(contexto, url, usuario, tamano) {
  const pagina = await contexto.newPage();
  await pagina.setViewport(tamano);
  const errores = [];
  pagina.on('pageerror', (e) => errores.push(String(e)));
  pagina.on('dialog', (d) => d.dismiss());
  await pagina.setRequestInterception(true);
  pagina.on('request', (r) => (PERMITIDOS.test(r.url()) ? r.continue() : r.abort()));
  await pagina.goto(url, { waitUntil: 'load' });
  await pagina.evaluate(async ({ email, password }) => {
    const estilo = document.createElement('style');
    // Sin animaciones y sin el resto de la app atrás: solo se compara Cartera.
    estilo.textContent = `*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}
      body>*:not(#cartera-modal):not(script):not(style){visibility:hidden!important}
      #cartera-modal,#cartera-modal *{visibility:visible}`;
    document.head.append(estilo);
    const auth = window.firebase.auth();
    const guardado = await new Promise((r) => {
      const dejar = auth.onAuthStateChanged((u) => {
        setTimeout(() => dejar());
        r(u);
      });
    });
    if (!guardado) await auth.signInWithEmailAndPassword(email, password);
  }, usuario);
  // El rol y los interruptores los carga la app misma.
  await pagina.waitForFunction(
    ({ role, vendor }) => window.userRole === role && (!vendor || window.assignedVendor === vendor),
    {},
    usuario
  ).catch(async (e) => {
    const estado = await pagina.evaluate(() => [
      window.userRole,
      window.assignedVendor,
      window.firebase?.auth?.().currentUser?.email,
      document.querySelector('#auth-overlay')?.innerText.slice(0, 200),
    ]);
    throw new Error(`la app no terminó de entrar: ${JSON.stringify([estado, errores])}`, { cause: e });
  });
  await pagina.waitForFunction(
    () =>
      window.fbDb
        .doc('app_config/feature_flags')
        .get({ source: 'cache' })
        .then(
          () => true,
          () => false
        ),
    { polling: 100 }
  );
  await pagina.evaluate(async () => {
    window.__lecturas = [];
    const P = window.firebase.firestore;
    for (const clase of [P.DocumentReference, P.CollectionReference]) {
      const original = clase.prototype.get;
      clase.prototype.get = async function (...a) {
        const r = await original.apply(this, a);
        if (/^(cartera_vendor|app_config\/feature_flags)/.test(this.path) && !r.metadata.fromCache)
          window.__lecturas.push([this.path.split('/')[0], r.size ?? 1]);
        return r;
      };
    }
    await document.fonts.ready;
  });
  return { pagina, errores };
}

export const lista = (pagina) =>
  pagina.waitForFunction(
    () => document.querySelectorAll('#cartera-modal #cartera-table tbody tr').length > 0,
    { timeout: 15_000 }
  );
/** Como si ya hubiera abierto Cartera alguna vez: sin React guardado abre la vieja. */
export const guardarReact = (pagina) =>
  pagina.evaluate(async () => {
    const c = await caches.open('shimano-react-19-3-1');
    await c.add('./chunks/react-19-3-1.js');
    const { uid } = window.firebase.auth().currentUser;
    localStorage.setItem('cartera_react', JSON.stringify({ uid, react: true }));
  });
export const abrir = (pagina) => pagina.evaluate(() => void window.openCarteraModal());
