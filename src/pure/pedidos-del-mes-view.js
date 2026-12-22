// @ts-check
/**
 * pedidos-del-mes-view.js (v1540, 2026-11-02, APP-06) — helpers puros de la
 * pantalla Pedidos del mes (src/domains/pedidos-del-mes.js). Sin DOM ni
 * Firebase: formato de números y filtros sobre la respuesta de
 * pedidosDelMesCF.
 */

/** @param {number} n */
export function fmtArs(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return '-';
  const s = Math.round(Math.abs(x))
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return (x < 0 ? '-$ ' : '$ ') + s;
}

/** @param {number} n */
export function fmtUds(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return '-';
  return Number.isInteger(x) ? String(x) : x.toFixed(2).replace('.', ',');
}

/**
 * Filtra clientes por búsqueda (nombre, código, localidad) y vendedor. Puro.
 * @param {any[]} clientes
 * @param {string} q
 * @param {string} vendedor
 */
export function filtrarClientes(clientes, q, vendedor) {
  const qq = String(q || '')
    .trim()
    .toUpperCase();
  const v = String(vendedor || '')
    .trim()
    .toUpperCase();
  return (clientes || []).filter((c) => {
    if (v && String(c.vendedor || '').toUpperCase() !== v) return false;
    if (!qq) return true;
    const hay = [c.nombre, c.cardCode, c.localidad, c.provincia].join(' ').toUpperCase();
    return qq.split(/\s+/).every((t) => hay.includes(t));
  });
}

/** Siguen en `roles` pero ya no venden (a MARTIN BOIERO lo reemplazó PACHI). */
const YA_NO_VENDEN = new Set(['MARTIN BOIERO']);

/**
 * Opciones del filtro de vendedor según el alcance que devolvió el servidor:
 * - admin y gerente: los que tienen facturación;
 * - interno: él primero y después sus parejas, hayan facturado o no;
 * - vendedor: ninguna (solo recibe sus clientes).
 * @param {any} datos respuesta de pedidosDelMesCF
 * @param {string} propio vendedor del usuario
 * @returns {string[]}
 */
export function opcionesVendedor(datos, propio) {
  const alc = (datos && datos.alcance) || {};
  const conFacturacion = new Set(
    ((datos && datos.clientes) || []).map((/** @type {any} */ c) => c.vendedor).filter(Boolean)
  );
  if (alc.nacional) return [...conFacturacion].sort();
  if (!Array.isArray(alc.vendedores) || alc.vendedores.length < 2) return [];
  const yo = String(propio || '')
    .trim()
    .toUpperCase();
  return alc.vendedores
    .filter((/** @type {string} */ v) => !YA_NO_VENDEN.has(v) || conFacturacion.has(v))
    .sort(
      (/** @type {string} */ a, /** @type {string} */ b) =>
        Number(b === yo) - Number(a === yo) || a.localeCompare(b)
    );
}

/**
 * Totales de la lista filtrada (los KPI del encabezado siguen al filtro).
 * @param {any[]} clientes
 */
export function totalesDe(clientes) {
  const skus = new Set();
  let ars = 0;
  for (const c of clientes) {
    ars += Number(c.totalArs) || 0;
    for (const s of c.skus || []) skus.add(s.sku);
  }
  return { clientes: clientes.length, skus: skus.size, ars: Math.round(ars * 100) / 100 };
}

/**
 * Vista Matriz: importe corto para una celda ("1,2M", "850k", "999").
 * @param {number} n
 */
export function fmtCorto(n) {
  const x = Number(n) || 0;
  const a = Math.abs(x);
  const signo = x < 0 ? '-' : '';
  if (a >= 1e6) return signo + (Math.round(a / 1e5) / 10).toString().replace('.', ',') + 'M';
  if (a >= 1e3) return signo + Math.round(a / 1e3) + 'k';
  return signo + Math.round(a);
}

/**
 * Vista Matriz: índice del primer mes con facturación en la vista. Los meses
 * anteriores no aportan nada (el sistema aún no tenía datos) y se ocultan.
 * Un mes cuenta si llega al 5% del mes más alto: una factura suelta de meses
 * atrás no arrastra columnas vacías para todos.
 * @param {number[]} totalesMes
 */
export function primerMesConDatos(totalesMes) {
  const t = (totalesMes || []).map((x) => Math.abs(Number(x) || 0));
  const max = Math.max(0, ...t);
  const i = t.findIndex((x) => x > 0 && x >= max * 0.05);
  return i < 0 ? 0 : i;
}

const MESES_CORTOS = [
  'Ene',
  'Feb',
  'Mar',
  'Abr',
  'May',
  'Jun',
  'Jul',
  'Ago',
  'Sep',
  'Oct',
  'Nov',
  'Dic',
];

/** @param {{ anio: number, mes: number }} m */
export function etiquetaMes(m) {
  return MESES_CORTOS[m.mes - 1] + ' ' + String(m.anio % 100).padStart(2, '0');
}

// ---------------------------------------------------------------------------
// Carga guardada en el teléfono: al abrir se muestra al instante la última
// carga (de este usuario, esta vista y este período) mientras llega la nueva.
// ---------------------------------------------------------------------------

const GUARDADO_MAX_MS = 24 * 3600 * 1000;
const GUARDADO_MAX_CHARS = 2_000_000;

/**
 * @param {string} uid
 * @param {'mes'|'matriz'} vista
 */
export function claveGuardada(uid, vista) {
  return uid ? 'pdm:v1:' + uid + ':' + vista : '';
}

/**
 * @param {any} storage localStorage o similar (puede faltar)
 * @param {string} clave
 * @param {string} periodo AAAA-MM (o 'matriz:AAAA-MM')
 * @param {number} nowMs
 */
export function leerGuardado(storage, clave, periodo, nowMs) {
  try {
    if (!storage || !clave) return null;
    const raw = storage.getItem(clave);
    if (!raw) return null;
    const x = JSON.parse(raw);
    if (!x || x.periodo !== periodo || !(nowMs - x.at < GUARDADO_MAX_MS)) return null;
    return x.data ?? null;
  } catch (_e) {
    return null;
  }
}

/**
 * Guarda sin fallar nunca: si no hay lugar o la carga es enorme, no guarda.
 * @param {any} storage
 * @param {string} clave
 * @param {string} periodo
 * @param {any} data
 * @param {number} nowMs
 */
export function guardarCarga(storage, clave, periodo, data, nowMs) {
  try {
    if (!storage || !clave) return;
    const raw = JSON.stringify({ at: nowMs, periodo, data });
    if (raw.length > GUARDADO_MAX_CHARS) {
      storage.removeItem(clave);
      return;
    }
    storage.setItem(clave, raw);
  } catch (_e) {
    // Sin lugar en el teléfono: se sigue sin guardar.
  }
}
