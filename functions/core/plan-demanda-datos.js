// @ts-check
/**
 * Plan de demanda: lectura de datos. Solo lee Firestore y BigQuery; las
 * funciones preparar* son puras.
 */
import { collectAsignadasConfirmadasFromPedidos } from './collect-asignadas-confirmadas-from-pedidos.js';
import { fechaLlegadaOC, normalizarVendorKey, sumarMeses } from './plan-demanda-core.js';
import { hoyArgentina, mapa } from './recomendados-datos.js';

const TOPE_BYTES = String(5 * 1024 ** 3);

/** Unidades netas (facturas menos notas de crédito) por vendedor, artículo y mes. */
export const CONSULTA_REFERENCIA = `-- planDemanda:referencia
SELECT vendedor_key, item_code, FORMAT_DATE('%Y-%m', doc_date) AS mes, SUM(cantidad) AS uds
FROM \`app-vendedores-shimano.shimano_app.v_ventas_lineas\`
WHERE is_pesca = TRUE AND item_code IS NOT NULL AND doc_date >= PARSE_DATE('%Y-%m-%d', @desde)
  AND (IFNULL(ARRAY_LENGTH(@vendedores), 0) = 0 OR vendedor_key IN UNNEST(@vendedores))
GROUP BY vendedor_key, item_code, mes`;

/** Líneas pendientes de órdenes de compra abiertas, de todos los depósitos. */
export const CONSULTA_OC = `-- planDemanda:oc
SELECT po.doc_num, CAST(po.doc_date AS STRING) AS doc_date,
  JSON_VALUE(l, '$.WarehouseCode') AS deposito,
  UPPER(JSON_VALUE(l, '$.ItemCode')) AS sku,
  SAFE_CAST(JSON_VALUE(l, '$.RemainingOpenQuantity') AS FLOAT64) AS pendiente,
  SAFE_CAST(JSON_VALUE(l, '$.Quantity') AS FLOAT64) AS cantidad,
  SAFE_CAST(JSON_VALUE(l, '$.InventoryQuantity') AS FLOAT64) AS cantidad_inventario,
  JSON_VALUE(l, '$.ShipDate') AS ship, JSON_VALUE(l, '$.U_reqDate') AS req,
  JSON_VALUE(l, '$.U_posDate') AS pos, JSON_VALUE(l, '$.U_proDate') AS pro
FROM \`app-vendedores-shimano.shimano_app.sap_purchase_orders_raw\` po,
  UNNEST(JSON_EXTRACT_ARRAY(po.lines_json)) AS l
WHERE po.document_status = 'bost_Open' AND COALESCE(po.cancelled, 'tNO') = 'tNO'
  AND SAFE_CAST(JSON_VALUE(l, '$.RemainingOpenQuantity') AS FLOAT64) > 0`;

/** Todas las líneas no canceladas, para estimar el plazo. */
export const CONSULTA_PLAZOS = `-- planDemanda:plazos
SELECT UPPER(JSON_VALUE(l, '$.ItemCode')) AS sku, CAST(po.doc_date AS STRING) AS doc_date,
  JSON_VALUE(l, '$.U_reqDate') AS req
FROM \`app-vendedores-shimano.shimano_app.sap_purchase_orders_raw\` po,
  UNNEST(JSON_EXTRACT_ARRAY(po.lines_json)) AS l
WHERE COALESCE(po.cancelled, 'tNO') = 'tNO'`;

const sku = (/** @type {unknown} */ s) =>
  String(s ?? '')
    .trim()
    .toUpperCase();

/**
 * @param {any[]} filas
 * @returns {Map<string, Record<string, number>>} clave `${vendorKey}__${sku}`
 */
export function prepararReferencia(filas) {
  const out = new Map();
  for (const f of filas) {
    const clave = `${normalizarVendorKey(f.vendedor_key)}__${sku(f.item_code)}`;
    const meses = out.get(clave) || {};
    meses[f.mes] = (meses[f.mes] || 0) + (Number(f.uds) || 0);
    out.set(clave, meses);
  }
  return out;
}

/**
 * @param {any[]} filas
 * @returns {Map<string, { docNum: number, docDate: string, deposito: string, pendiente: number, fechaLlegada: string|null, fechas: { ship: any, req: any, pos: any, pro: any }, unidadDistinta: boolean }[]>}
 */
export function prepararOrdenesCompra(filas) {
  const out = new Map();
  for (const f of filas) {
    const k = sku(f.sku);
    const lista = out.get(k) || [];
    lista.push({
      docNum: Number(f.doc_num),
      docDate: String(f.doc_date ?? ''),
      deposito: String(f.deposito ?? ''),
      pendiente: Number(f.pendiente) || 0,
      fechaLlegada: fechaLlegadaOC({ U_proDate: f.pro, U_reqDate: f.req, ShipDate: f.ship }),
      fechas: { ship: f.ship ?? null, req: f.req ?? null, pos: f.pos ?? null, pro: f.pro ?? null },
      unidadDistinta: Number(f.cantidad) !== Number(f.cantidad_inventario),
    });
    out.set(k, lista);
  }
  return out;
}

/**
 * Stock libre: depósito 11 menos asignado y confirmado, como Pedidos recomendados.
 * @param {{ snapshot: any, pedidos: any[], ahora: number }} x
 * @returns {Map<string, number>}
 */
export function stockLibrePorSku({ snapshot, pedidos, ahora }) {
  const reservas = collectAsignadasConfirmadasFromPedidos(pedidos, ahora);
  const out = new Map();
  for (const [k, whs] of Object.entries(mapa(snapshot.warehouseBreakdown))) {
    const s = sku(k);
    const fisico = Math.max(0, Number(/** @type {any} */ (whs)?.['11']) || 0);
    const reservado = (reservas.asignadasBySku[s] || 0) + (reservas.confirmadasBySku[s] || 0);
    out.set(s, Math.max(0, Math.floor(fisico - reservado)));
  }
  return out;
}

/**
 * Lee todo lo que necesita el ensayo. No escribe nada.
 * @param {{ db: any, bq: any, ahora: number, vendedores: string[] }} deps
 */
export async function leerDatosEnsayo({ db, bq, ahora, vendedores }) {
  const hoy = hoyArgentina(ahora);
  const desde = `${sumarMeses(hoy.slice(0, 7), -12)}-01`;
  const docs = async (/** @type {any} */ q) =>
    (await q.get()).docs.map((/** @type {any} */ d) => d.data());
  const consulta = (/** @type {string} */ query, /** @type {any} */ extra = {}) =>
    bq
      .query({ query, maximumBytesBilled: TOPE_BYTES, ...extra })
      .then((/** @type {any[]} */ r) => r[0]);
  const [snapshot, pedidos, trozos, roles, ref, oc, plazosFilas] = await Promise.all([
    db
      .doc('app_config/stock_snapshot')
      .get()
      .then((/** @type {any} */ d) => d.data() || {}),
    docs(db.collection('pedidos').where('closedAt', '==', null)),
    docs(db.collection('product_catalog')),
    docs(db.collection('roles')),
    consulta(CONSULTA_REFERENCIA, {
      params: { desde, vendedores: vendedores.map(normalizarVendorKey) },
      types: { desde: 'STRING', vendedores: ['STRING'] },
    }),
    consulta(CONSULTA_OC),
    consulta(CONSULTA_PLAZOS),
  ]);
  /** @type {Map<string, { desc: string, fam: string, sub: string }>} */
  const catalogo = new Map();
  for (const t of trozos)
    for (const it of t.items || [])
      catalogo.set(sku(it.code), {
        desc: String(it.desc ?? ''),
        fam: it.fam ?? '',
        sub: it.sub ?? '',
      });
  const stockLibre = stockLibrePorSku({ snapshot, pedidos, ahora });
  for (const [nombre, n] of Object.entries({
    catalogo: catalogo.size,
    stock: stockLibre.size,
    referencia: ref.length,
  })) {
    if (n === 0) throw new Error(`plan-demanda: la fuente "${nombre}" vino vacía`);
  }
  for (const s of catalogo.keys()) if (!stockLibre.has(s)) stockLibre.set(s, 0);
  /** @type {Map<string, { docDate: string, reqDate: string|null }[]>} */
  const plazos = new Map();
  for (const f of plazosFilas) {
    const k = sku(f.sku);
    if (!plazos.has(k)) plazos.set(k, []);
    plazos.get(k)?.push({ docDate: String(f.doc_date ?? ''), reqDate: f.req ?? null });
  }
  const clavesApp = new Set(
    roles
      .filter(
        (/** @type {any} */ r) => ['vendedor', 'interno', 'admin'].includes(r.role) && r.vendor
      )
      .map((/** @type {any} */ r) => normalizarVendorKey(r.vendor))
  );
  return {
    hoy,
    desde,
    catalogo,
    preLanzamiento: new Set(Object.keys(mapa(snapshot.preLanzamientoBySku)).map(sku)),
    stockLibre,
    referencia: prepararReferencia(ref),
    ordenes: prepararOrdenesCompra(oc),
    plazos,
    clavesApp,
  };
}
