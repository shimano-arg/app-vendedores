// Mide cuánto tarda en dibujarse el Planner, con el index.html real y pedidos
// inventados (siempre los mismos). Sin sesión: todo pedido a Firebase o Google
// APIs se bloquea.
//
//   node scripts/perf/bench-planner.mjs [carpeta] [tarjetas]
//
// Para comparar dos versiones, correrlo con la carpeta de cada una.
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import puppeteer from 'puppeteer-core';

const RAIZ = resolve(process.argv[2] || '.');
const TARJETAS = Number(process.argv[3]) || 300;
const VUELTAS = 15;
const CDN = ['unpkg.com', 'cdn.jsdelivr.net', 'www.gstatic.com', 'cdnjs.cloudflare.com'];
const CONFIG = `window.__FIREBASE_CONFIG__ =
  { apiKey: 'demo', projectId: 'demo-planner', appId: 'demo', authDomain: 'localhost' };`;
const TIPOS = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
};

export async function servir(carpeta) {
  const raiz = resolve(carpeta);
  const servidor = createServer(async (req, res) => {
    const ruta = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (ruta === '/firebase-config-active.js') {
      res.writeHead(200, { 'content-type': TIPOS['.js'] }).end(CONFIG);
      return;
    }
    const archivo = resolve(join(raiz, ruta === '/' ? 'index.html' : ruta));
    try {
      if (!archivo.startsWith(raiz + sep)) throw new Error('fuera de la carpeta');
      const cuerpo = await readFile(archivo);
      const tipo = TIPOS[extname(archivo)] || 'application/octet-stream';
      res.writeHead(200, { 'content-type': tipo }).end(cuerpo);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok));
  return servidor;
}

/** Abre la app con el Planner a la vista y `tarjetas` pedidos inventados. */
export async function abrirPlanner(navegador, servidor, { ancho, alto, tarjetas }) {
  const pagina = await navegador.newPage();
  await pagina.setViewport({ width: ancho, height: alto });
  await pagina.setRequestInterception(true);
  const local = `127.0.0.1:${servidor.address().port}`;
  pagina.on('request', (r) => {
    const u = new URL(r.url());
    const permitido =
      u.host === local || CDN.includes(u.host) || ['data:', 'blob:'].includes(u.protocol);
    if (permitido) r.continue();
    else r.abort();
  });
  pagina.on('dialog', (d) => d.dismiss());
  await pagina.evaluateOnNewDocument(() => {
    delete Object.getPrototypeOf(navigator).serviceWorker;
  });
  await pagina.goto(`http://${local}/`, { waitUntil: 'load' });
  await pagina.evaluate((n) => {
    const ahora = Date.now();
    const inicioMes = new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();
    for (let i = 0; i < n; i++) {
      const etapa = ['oferta', 'ordenes', 'facturar', 'cobrado', 'cobrado'][i % 5];
      const f = new Date(Math.max(inicioMes, ahora - (i % 25) * 86400000 - i * 60000));
      const fecha = f.toISOString();
      const lineas = Array.from({ length: 4 + (i % 20) }, (_, k) => ({
        code: `SKU${k}`,
        state: 'confirmed',
        qty: k + 1,
        qtyOpen: 1,
        precio: 1234.5 * (k + 1),
        qtyInvoiced: etapa === 'facturar' ? 1 : 0,
        enTransito: i % 7 === 0,
      }));
      const sap = { docNum: 1000 + i, transferredAt: fecha };
      if (etapa !== 'oferta') {
        Object.assign(sap, { orderDocEntry: i + 1, orderDocNum: 5000 + i, orderSyncedAt: fecha });
      }
      window.plannerPedidosCache.set(`p${i}`, {
        id: `p${i}`,
        clientName: `Cliente inventado ${i % 80}`,
        vendorAssigned: `VENDEDOR ${i % 9}`,
        createdAt: fecha,
        updatedAt: fecha,
        orderNumber: `ORDEN ${i}`,
        transferidoSAP: sap,
        lines: lineas,
        ...(etapa === 'cobrado' && { paidStatus: 'paid', paidAmount: 98765 + i, cobradoAt: fecha }),
        ...(etapa === 'facturar' && { firstInvoicedAt: fecha, invoicedAmount: 54321 + i }),
        ...(i % 6 === 0 && { observaciones: 'Entregar por la mañana y avisar antes de salir.' }),
      });
    }
    // Sin sesión quedan encima y taparían el tablero.
    for (const id of ['splash', 'auth-overlay']) document.getElementById(id).style.display = 'none';
    document.getElementById('planner-board-modal').style.display = 'flex';
  }, tarjetas);
  return pagina;
}

export const lanzar = () =>
  puppeteer.launch({
    executablePath:
      process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true,
  });

const centil = (xs, p) => xs[Math.min(xs.length - 1, Math.ceil(xs.length * p) - 1)];

async function medir(pagina) {
  const tiempos = await pagina.evaluate(async (vueltas) => {
    const pintado = () => new Promise((ok) => requestAnimationFrame(() => setTimeout(ok, 0)));
    const salida = [];
    for (let i = -3; i < vueltas; i++) {
      await new Promise((ok) => setTimeout(ok, 50));
      await pintado();
      const t0 = performance.now();
      window.renderPlannerKanban();
      const t1 = performance.now();
      await pintado();
      if (i >= 0) salida.push([t1 - t0, performance.now() - t0]);
    }
    return salida;
  }, VUELTAS);
  const resumen = (i) => {
    const xs = tiempos.map((t) => t[i]).sort((a, b) => a - b);
    return `${centil(xs, 0.5).toFixed(0)} / ${centil(xs, 0.95).toFixed(0)}`;
  };
  return { armado: resumen(0), 'hasta verse': resumen(1) };
}

async function principal() {
  const servidor = await servir(RAIZ);
  const navegador = await lanzar();
  const filas = {};
  try {
    for (const [nombre, ancho, alto, cpu] of [
      ['computadora', 1440, 900, 1],
      ['celular', 390, 844, 1],
      ['celular, CPU 4 veces más lenta', 390, 844, 4],
    ]) {
      const pagina = await abrirPlanner(navegador, servidor, { ancho, alto, tarjetas: TARJETAS });
      await pagina.emulateCPUThrottling(cpu);
      filas[nombre] = await medir(pagina);
      await pagina.emulateCPUThrottling(1);
      filas[nombre].cerrado = await pagina.evaluate(() => {
        window.closePlannerBoardModal();
        const raiz = document.getElementById('planner-kanban-root');
        const mira = new MutationObserver(() => {});
        mira.observe(raiz, { childList: true });
        for (let i = 0; i < 5; i++) window.renderPlannerKanban();
        return `${mira.takeRecords().length} de 5`;
      });
      await pagina.close();
    }
  } finally {
    await navegador.close();
    servidor.close();
  }
  console.log(`${TARJETAS} tarjetas, ${VUELTAS} dibujos. En ms: mediana / p95.`);
  console.table(filas);
}

if (process.argv[1]?.endsWith('bench-planner.mjs')) await principal();
