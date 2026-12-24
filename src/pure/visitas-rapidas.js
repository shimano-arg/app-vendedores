// @ts-check
/**
 * visitas-rapidas.js — helpers puros de Visita / Contacto rápido en lista
 * para tildar (mismo diseño que Target Altas). Sin DOM ni Firebase: el
 * modal de index.html les pasa los datos ya cargados en la app.
 */

const MESES = [
  'ENERO',
  'FEBRERO',
  'MARZO',
  'ABRIL',
  'MAYO',
  'JUNIO',
  'JULIO',
  'AGOSTO',
  'SEPTIEMBRE',
  'OCTUBRE',
  'NOVIEMBRE',
  'DICIEMBRE',
];

/** @param {any} s */
const norm = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();

/** Clave de comparación de un nombre de cliente (sin acentos ni mayúsculas). */
export const claveCliente = norm;

/** Clave de vendedor como la guarda la app: sin espacios de más y en mayúsculas. */
export const claveVendedor = (/** @type {any} */ v) =>
  String(v || '')
    .trim()
    .toUpperCase();

/**
 * @typedef {{ nombre: string, localidad: string, provincia: string, cardCode: string, vendedor: string }} ClienteRapido
 * `vendedor`: clave del vendedor dueño del cliente, en mayúsculas.
 */

/**
 * Clientes que el usuario puede tildar: los del mapa con alta en SAP y las
 * altas aprobadas (con código SAP o provisorias), de los vendedores
 * permitidos. Sin repetir nombres, ordenados por nombre.
 * @param {{
 *   puntos: any[],
 *   altas: any[],
 *   esConfirmado: (provincia: string, localidad: string, nombre: string) => boolean,
 *   vendedorDe: (punto: any, nombre: string) => string,
 *   codigoDe?: (nombre: string) => string,
 *   permitidos: Set<string>|null,
 * }} x `permitidos` null = sin restricción (admin, gerente)
 * @returns {ClienteRapido[]}
 */
export function clientesParaTildar({
  puntos,
  altas,
  esConfirmado,
  vendedorDe,
  codigoDe,
  permitidos,
}) {
  const ok = (/** @type {any} */ v) => !permitidos || permitidos.has(claveVendedor(v));
  /** @type {Map<string, ClienteRapido>} */
  const porNombre = new Map();
  for (const p of puntos || []) {
    for (const n of (p && p.clients) || []) {
      if (!n || porNombre.has(norm(n))) continue;
      if (!esConfirmado(p.province, p.name, n)) continue;
      const vendedor = claveVendedor(vendedorDe(p, n));
      if (!ok(vendedor)) continue;
      porNombre.set(norm(n), {
        nombre: n,
        localidad: p.name || '',
        provincia: p.province || '',
        cardCode: (codigoDe && codigoDe(n)) || '',
        vendedor,
      });
    }
  }
  for (const a of altas || []) {
    const nom = (a && (a.comercio || a.fantasia)) || '';
    if (!nom || porNombre.has(norm(nom))) continue;
    const esSap = !!a.cardCodeSap;
    const esProvisorio = !!a.manualSapPending && !a.cardCodeSap;
    if (!esSap && !esProvisorio) continue;
    if (!ok(a.assignedVendor)) continue;
    porNombre.set(norm(nom), {
      nombre: nom,
      localidad: a.localidad || '',
      provincia: a.provincia || '',
      cardCode: a.cardCodeSap || '',
      vendedor: claveVendedor(a.assignedVendor),
    });
  }
  return [...porNombre.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

/**
 * Nombres (en minúsculas) ya registrados ese mes con ese tipo. Una visita
 * sin tipo cuenta como visita (registros viejos).
 * @param {any[]} visitas
 * @param {{ mes: string, anio: number, tipo: 'visita'|'contacto' }} x
 * @returns {Set<string>}
 */
export function yaRegistrados(visitas, { mes, anio, tipo }) {
  const out = new Set();
  for (const v of visitas || []) {
    if (!v || String(v.mes || '').toUpperCase() !== mes || Number(v.anio) !== anio) continue;
    if ((v.interactionType || 'visita') !== tipo) continue;
    if (v.tienda) out.add(norm(v.tienda));
  }
  return out;
}

/**
 * Filtra por texto y, si se indica, por vendedor. No cambia el orden.
 * @param {ClienteRapido[]} lista
 * @param {string} q
 * @param {string} [vendedor] clave del vendedor; vacío = todos
 */
export function filtrarClientesRapidos(lista, q, vendedor) {
  const partes = norm(q).split(/\s+/).filter(Boolean);
  const v = claveVendedor(vendedor);
  if (!partes.length && !v) return lista;
  return lista.filter((c) => {
    if (v && claveVendedor(c.vendedor) !== v) return false;
    const hay = norm([c.nombre, c.localidad, c.provincia, c.cardCode].join(' '));
    return partes.every((t) => hay.includes(t));
  });
}

/**
 * Vendedores presentes en la lista, para el filtro: [{ clave, cantidad }]
 * ordenados por clave. Los clientes sin vendedor no suman opción.
 * @param {ClienteRapido[]} lista
 * @returns {{ clave: string, cantidad: number }[]}
 */
export function vendedoresDeLista(lista) {
  /** @type {Map<string, number>} */
  const cuenta = new Map();
  for (const c of lista || []) {
    const v = claveVendedor(c && c.vendedor);
    if (v) cuenta.set(v, (cuenta.get(v) || 0) + 1);
  }
  return [...cuenta.entries()]
    .map(([clave, cantidad]) => ({ clave, cantidad }))
    .sort((a, b) => a.clave.localeCompare(b.clave, 'es'));
}

/**
 * A nombre de quién se guarda la visita que carga un VDI: la pareja VDE
 * dueña del cliente, o null (queda a nombre de quien la carga) si el cliente
 * es suyo o de un vendedor que no es su pareja.
 * @template {{ uid: string, vendor: string }} P
 * @param {ClienteRapido} cliente
 * @param {P[]} parejas
 * @returns {P|null}
 */
export function parejaDuenaDelCliente(cliente, parejas) {
  const v = claveVendedor(cliente && cliente.vendedor);
  if (!v) return null;
  return (parejas || []).find((p) => p && p.uid && claveVendedor(p.vendor) === v) || null;
}

/**
 * El mes actual y los 12 anteriores.
 * @param {Date} hoy
 */
export function mesesRapidos(hoy) {
  const out = [];
  for (let i = 0; i < 13; i++) {
    const d = new Date(hoy.getFullYear(), hoy.getMonth() - i, 1);
    const mes = MESES[d.getMonth()];
    out.push({
      value: d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'),
      mes,
      anio: d.getFullYear(),
      label: mes.charAt(0) + mes.slice(1).toLowerCase() + ' ' + d.getFullYear(),
    });
  }
  return out;
}

/**
 * @param {number} nuevos
 * @param {number} ya
 * @param {number} total
 */
export function textoResumen(nuevos, ya, total) {
  return [
    nuevos + (nuevos === 1 ? ' nuevo' : ' nuevos'),
    ya ? ya + (ya === 1 ? ' ya registrado' : ' ya registrados') : '',
    total + (total === 1 ? ' cliente' : ' clientes'),
  ]
    .filter(Boolean)
    .join(' · ');
}
