// Mide cuánto tarda la tarjeta "Disponible" del panel izquierdo, con el
// index.html real y datos inventados (siempre los mismos). Sin sesión.
//
//   node scripts/perf/bench-disponible.mjs [carpeta]
//
// Para comparar dos versiones, correrlo con la carpeta de cada una.
import { resolve } from 'node:path';
import { abrirPlanner, lanzar, servir } from './bench-planner.mjs';

const VUELTAS = 12;

/** Carga 904 pedidos, 60 órdenes en espera y 1.500 artículos inventados. */
function cargar() {
  let s = 7;
  const n = (max) => {
    s = (s * 48271) % 2147483647;
    return s % max;
  };
  const fecha = () => new Date(Date.now() - n(240) * 3600000).toISOString();
  const pedidos = Array.from({ length: 904 }, (_, i) => ({
    _fsId: `p${i}`,
    clientCardCode: `C${n(250)}`,
    clientName: `Cliente inventado ${i}`,
    closedAt: i % 904 < 255 ? fecha() : null,
    confirmedAt: fecha(),
    lines: Array.from({ length: 1 + n(30) }, () => ({
      code: `SKU${n(1500)}`,
      state: ['BO', 'ASIG', 'confirmed', 'cancelled'][n(4)],
      qtyOpen: n(6),
      asigAt: fecha(),
    })),
  }));
  const espera = Array.from({ length: 60 }, (_, i) => ({
    _id: `w${i}`,
    clientCardCode: `C${n(250)}`,
    clientName: `Cliente inventado ${i}`,
    items: Array.from({ length: 1 + n(30) }, () => ({ code: `SKU${n(1500)}`, qty: 1 + n(5) })),
  }));
  for (let i = 0; i < 1500; i++) {
    STOCK_WAREHOUSE_BREAKDOWN[`SKU${i}`] = { 11: n(12), 12: 0 };
    PRICE_LIST_MAP[`SKU${i}`] = 100 + i;
  }
  window.userRole = 'admin';
  window.globalPedidos = pedidos;
  window.revisionWaitlist = espera;
  document.getElementById('planner-board-modal').style.display = 'none';
  for (const f of ['waitlist', 'pedidos', 'stock', 'stockApp', 'prices', 'temporalPrices']) {
    window._scheduleWaitlistDisponibleRefresh(f);
  }
  window._renderWaitlistSidebar();
}

/** Un aviso de pedidos por vuelta: tiempo del cálculo y cuántos hubo. */
async function medir(vueltas) {
  const espera = (ms) => new Promise((ok) => setTimeout(ok, ms));
  await espera(500);
  const puro = window.__phase0.pure.waitlistSidebarSummary;
  const original = window._renderWaitlistDisponibleCard;
  const tiempos = [];
  let calculos = 0;
  const sumar = puro.computeDisponibleConStockTotal;
  puro.computeDisponibleConStockTotal = (...a) => {
    calculos++;
    return sumar(...a);
  };
  window._renderWaitlistDisponibleCard = (...a) => {
    const t0 = performance.now();
    original(...a);
    tiempos.push(performance.now() - t0);
  };
  for (let i = 0; i < vueltas; i++) {
    window.globalPedidos = window.globalPedidos.slice();
    window._scheduleWaitlistDisponibleRefresh('pedidos');
    const hasta = tiempos.length;
    for (let k = 0; k < 60 && tiempos.length === hasta; k++) await espera(50);
  }
  tiempos.sort((a, b) => a - b);
  const centil = (p) => tiempos[Math.min(tiempos.length - 1, Math.ceil(tiempos.length * p) - 1)];
  return {
    mediana: Math.round(centil(0.5)),
    p95: Math.round(centil(0.95)),
    calculos: `${calculos} de ${vueltas}`,
    importe: document.getElementById('slft-wl-disp-val').textContent,
  };
}

const servidor = await servir(resolve(process.argv[2] || '.'));
const navegador = await lanzar();
const filas = {};
try {
  for (const [nombre, ancho, alto, cpu] of [
    ['computadora', 1440, 900, 1],
    ['computadora, CPU 4 veces más lenta', 1440, 900, 4],
    ['celular (panel oculto)', 390, 844, 1],
  ]) {
    const pagina = await abrirPlanner(navegador, servidor, { ancho, alto, tarjetas: 0 });
    // Sin sesión, la app limpia sus datos poco después de abrir.
    await new Promise((ok) => setTimeout(ok, 2000));
    await pagina.evaluate(cargar);
    await pagina.emulateCPUThrottling(cpu);
    filas[nombre] = await pagina.evaluate(medir, VUELTAS);
    await pagina.close();
  }
} finally {
  await navegador.close();
  servidor.close();
}
console.log(`904 pedidos, 60 órdenes, ${VUELTAS} avisos. En ms.`);
console.table(filas);
