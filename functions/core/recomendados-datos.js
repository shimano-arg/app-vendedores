// @ts-check
/**
 * Pedidos recomendados: lectura y preparación de los datos del cálculo.
 *
 * `leerDatos` es lo único que toca Firestore y BigQuery, y solo lee. El resto
 * son funciones puras que traducen cada fuente a lo que espera
 * recomendados-core.js.
 */
import { collectAsignadasConfirmadasFromPedidos } from './collect-asignadas-confirmadas-from-pedidos.js';
import { LOCALIDADES_CENTRO } from './localidades-centro.js';
import { normalizarTexto } from './recomendados-core.js';

const VENTANA_MESES = 24;

/** Solo lo facturado de pesca, por cliente, artículo y documento. */
export const CONSULTA_VENTAS = `-- pedidosRecomendados:ventas
SELECT
  card_code AS cc, item_code AS sku, CAST(doc_date AS STRING) AS fecha,
  doc_entry AS doc, doc_kind AS tipo, SUM(cantidad) AS uds, SUM(importe_linea_ars) AS ars
FROM \`app-vendedores-shimano.shimano_app.v_ventas_lineas\`
WHERE is_pesca = TRUE AND card_code IS NOT NULL
  AND doc_date >= DATE_SUB(CURRENT_DATE('America/Argentina/Buenos_Aires'), INTERVAL @meses MONTH)
GROUP BY cc, sku, fecha, doc, tipo`;

const codigo = (/** @type {unknown} */ s) =>
  String(s ?? '')
    .trim()
    .toUpperCase();

/** Varios mapas de la foto de stock se guardan como texto JSON. */
export function mapa(/** @type {any} */ v) {
  const o = typeof v === 'string' ? JSON.parse(v) : v;
  return o && typeof o === 'object' ? o : {};
}

/**
 * Precio por artículo. La lista vigente le gana a la temporal.
 * @param {any} precios
 * @param {any} temporales
 */
export function prepararPrecios(precios, temporales) {
  /** @type {Map<string, number>} */
  const lista = new Map();
  for (const fuente of [temporales, precios]) {
    for (const [k, v] of Object.entries(fuente || {})) {
      if (Number(v) > 0) lista.set(codigo(k), Number(v));
    }
  }
  return lista;
}

/** Fecha de hoy en Argentina, AAAA-MM-DD. */
export function hoyArgentina(/** @type {number} */ ms) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(
    new Date(ms)
  );
}

/**
 * Clientes a los que se les puede vender: activos en SAP y con un vendedor.
 * @param {any[]} docs client_applications
 */
export function prepararClientes(docs) {
  /** @type {Map<string, any>} */
  const out = new Map();
  for (const d of docs) {
    const cc = codigo(d.cardCodeSap);
    const vendedor = codigo(d.assignedVendor);
    if (!cc || out.has(cc)) continue;
    if (!vendedor || vendedor === 'EMPLEADO' || vendedor.startsWith('ADMIN_')) continue;
    if (d.sapFrozen === 'tYES' || d.sapValid === 'tNO') continue;
    out.set(cc, {
      cardCode: cc,
      nombre: String(d.fantasia || d.comercio || cc).trim(),
      razonSocial: String(d.comercio || '').trim(),
      localidad: String(d.localidadFinal || d.localidad || '').trim(),
      provincia: String(d.provincia || '').trim(),
      vendedor,
      lat: typeof d.lat === 'number' ? d.lat : null,
      lng: typeof d.lng === 'number' ? d.lng : null,
      precision: String(d.geoPrecision || ''),
    });
  }
  return [...out.values()];
}

/**
 * Artículos con su stock libre: depósito 11 menos asignado y confirmado.
 * @param {{ snapshot: any, precios: any, preciosTemporales: any, catalogo: any[], pedidos: any[], ahora: number }} x
 */
export function prepararArticulos({
  snapshot,
  precios,
  preciosTemporales,
  catalogo,
  pedidos,
  ahora,
}) {
  const reservas = collectAsignadasConfirmadasFromPedidos(pedidos, ahora);
  const bloqueados = new Set(Object.keys(mapa(snapshot.preLanzamientoBySku)).map(codigo));
  const lista = prepararPrecios(precios, preciosTemporales);
  const fichas = new Map(catalogo.map((c) => [codigo(c.code), c]));
  /** @type {Map<string, { sku: string, desc: string, precio: number, libre: number }>} */
  const out = new Map();
  for (const [k, whs] of Object.entries(mapa(snapshot.warehouseBreakdown))) {
    const sku = codigo(k);
    const ficha = fichas.get(sku);
    const precio = lista.get(sku);
    if (!ficha || !precio || bloqueados.has(sku)) continue;
    // Material de exhibición: no se vende.
    if (normalizarTexto(ficha.sub) === 'POP') continue;
    const fisico = Math.max(0, Number(/** @type {any} */ (whs)?.['11']) || 0);
    const reservado = (reservas.asignadasBySku[sku] || 0) + (reservas.confirmadasBySku[sku] || 0);
    const libre = Math.max(0, Math.floor(fisico - reservado));
    if (libre > 0) out.set(sku, { sku, desc: limpiarDescripcion(ficha.desc), precio, libre });
  }
  return [...out.values()];
}

/** SAP trae comillas repetidas en las medidas en pulgadas. */
export function limpiarDescripcion(/** @type {unknown} */ desc) {
  return String(desc ?? '')
    .replace(/^"+|"+$/g, '')
    .replace(/"{2,}/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Lo que cada cliente ya tiene pedido y sin entregar: pedidos abiertos, lista
 * de espera y ofertas abiertas en SAP. Es un conjunto: las fuentes se pisan.
 * @param {{ pedidos: any[], espera: any[], snapshot: any }} x
 * @returns {Map<string, Set<string>>}
 */
export function prepararPendientes({ pedidos, espera, snapshot }) {
  /** @type {Map<string, Set<string>>} */
  const out = new Map();
  const sumar = (/** @type {unknown} */ cc, /** @type {unknown} */ sku) => {
    const c = codigo(cc);
    const s = codigo(sku);
    if (!c || !s) return;
    const actual = out.get(c);
    if (actual) actual.add(s);
    else out.set(c, new Set([s]));
  };
  for (const p of pedidos) {
    if (p.closedAt) continue;
    for (const l of p.lines || []) {
      if (['BO', 'ASIG', 'confirmed'].includes(l?.state) && Number(l.qtyOpen) > 0) {
        sumar(p.clientCardCode, l.code);
      }
    }
  }
  for (const w of espera) {
    if (w.closedAt || w.stage === 'consumed') continue;
    for (const i of w.items || []) sumar(w.clientCardCode, i?.code);
  }
  for (const [sku, d] of Object.entries(mapa(snapshot.backorderBySkuDetail))) {
    for (const [cc, n] of Object.entries(/** @type {any} */ (d)?.porCliente || {})) {
      if (Number(n) > 0) sumar(cc, sku);
    }
  }
  return out;
}

/** @param {any[]} filas */
export function prepararVentas(filas) {
  return filas.map((f) => ({
    cc: codigo(f.cc),
    sku: codigo(f.sku),
    fecha: String(f.fecha),
    doc: String(f.doc),
    tipo: String(f.tipo),
    uds: Number(f.uds) || 0,
    ars: Number(f.ars) || 0,
  }));
}

/**
 * Lee todo y lo deja listo para calcularRecomendados. No escribe nada.
 * @param {{ db: any, bq: any, ahora: number }} deps
 */
export async function leerDatos({ db, bq, ahora }) {
  const doc = async (/** @type {string} */ ruta) => (await db.doc(ruta).get()).data() || {};
  const docs = async (/** @type {any} */ q) =>
    (await q.get()).docs.map((/** @type {any} */ d) => d.data());
  const [snapshot, lista, temporal, config, clientes, pedidos, espera, trozos, ventas] =
    await Promise.all([
      doc('app_config/stock_snapshot'),
      doc('app_config/price_list'),
      doc('app_config/price_list_temporal'),
      doc('app_config/recomendados_config'),
      docs(db.collection('client_applications').where('cardCodeSap', '>', '')),
      docs(db.collection('pedidos').where('closedAt', '==', null)),
      docs(db.collection('revision_waitlist')),
      docs(db.collection('product_catalog')),
      bq
        .query({
          query: CONSULTA_VENTAS,
          params: { meses: VENTANA_MESES },
          maximumBytesBilled: String(5 * 1024 ** 3),
        })
        .then((/** @type {any[]} */ r) => r[0]),
    ]);
  const catalogo = trozos.flatMap((/** @type {any} */ t) => t.items || []);
  // Sin alguna de las fuentes el resultado sería engañoso: mejor no calcular.
  for (const [nombre, n] of Object.entries({
    ventas: ventas.length,
    clientes: clientes.length,
    catalogo: catalogo.length,
    stock: Object.keys(mapa(snapshot.warehouseBreakdown)).length,
    precios: Object.keys(lista.prices || {}).length,
  })) {
    if (n === 0) throw new Error(`recomendados: la fuente "${nombre}" vino vacía`);
  }
  return {
    config,
    datos: {
      hoy: hoyArgentina(ahora),
      ventas: prepararVentas(ventas),
      clientes: prepararClientes(clientes),
      articulos: prepararArticulos({
        snapshot,
        precios: lista.prices,
        preciosTemporales: temporal.prices,
        catalogo,
        pedidos,
        ahora,
      }),
      pendientes: prepararPendientes({ pedidos, espera, snapshot }),
      centros: LOCALIDADES_CENTRO,
    },
  };
}
