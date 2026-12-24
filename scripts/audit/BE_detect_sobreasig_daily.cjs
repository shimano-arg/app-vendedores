#!/usr/bin/env node
// BE_detect_sobreasig_daily — auditoría diaria de sobreasignación. Solo lee
// pedidos y stock; lo único que escribe son los totales para el Panel de Control
// (app_config/sync_status, syncs.ghControlAsignacion.hallazgos).
//
// Dos preguntas:
//   1. ¿Qué productos tienen más unidades prometidas que stock en depósito 11?
//   2. ¿Qué ofertas cerró SAP en los últimos 7 días sin pasar todas las unidades
//      a una orden? Las anteriores van solo como total.
//
// Reglas:
// - El stock de la foto ya es neto (InStock - Committed): las órdenes de SAP
//   están descontadas y no se vuelven a restar.
// - Prometido = ASIG que reservan stock físico + unidades abiertas en ofertas.
// - Lo abierto en una oferta lo dice la copia de SAP en BigQuery, que puede
//   tener horas de atraso: el informe muestra de cuándo es. Si la oferta
//   todavía no está ahí, se usa lo que dice la app.
//
// EL REPOSITORIO ES PÚBLICO: los registros y archivos de GitHub Actions los ve
// cualquiera. Por consola salen solo totales; el detalle con clientes va por
// mail (--mail) o a un archivo local (--html=ruta).
//
// Uso local:
//   node scripts/audit/BE_detect_sobreasig_daily.cjs --html=informe.html
//
// Salida: 0 la auditoría corrió (haya o no algo para mirar), 2 falló.
// 2026-12-22: antes salía 1 cuando encontraba algo y el panel lo mostraba en
// rojo "Falla" todos los días. Ahora los hallazgos van al panel en amarillo.
'use strict';

const PROJECT = 'app-vendedores-shimano';
const DATASET = `${PROJECT}.shimano_app`;

const DIAS_INCOMPLETAS = 7;

const num = (v) => Number(v) || 0;
const norm = (v) => String(v || '').trim().toUpperCase();
const sumar = (arr, campo) => arr.reduce((s, x) => s + x[campo], 0);

// Por cada línea de oferta: pedidas, todavía abiertas y pasadas a un documento
// posterior (orden, remito o factura hechos desde la oferta).
const SQL_OFERTAS = `
WITH docs AS (
  SELECT lines_json FROM \`${DATASET}.sap_orders_raw\` WHERE cancelled = 'tNO'
  UNION ALL SELECT lines_json FROM \`${DATASET}.sap_deliveries_raw\` WHERE cancelled = 'tNO'
  UNION ALL SELECT lines_json FROM \`${DATASET}.sap_invoices_raw\` WHERE cancelled = 'tNO'
), pasadas AS (
  SELECT CAST(JSON_VALUE(l, '$.BaseEntry') AS INT64) entry,
         CAST(JSON_VALUE(l, '$.BaseLine') AS INT64) linea,
         SUM(CAST(JSON_VALUE(l, '$.Quantity') AS FLOAT64)) u
  FROM docs, UNNEST(JSON_QUERY_ARRAY(lines_json)) l
  WHERE JSON_VALUE(l, '$.BaseType') = '23'
  GROUP BY 1, 2
)
SELECT q.doc_entry, q.doc_num, q.cancelled,
       FORMAT_DATE('%F', q.update_date) actualizada,
       FORMAT_TIMESTAMP('%FT%TZ', q._sync_timestamp) leida,
       JSON_VALUE(l, '$.ItemCode') sku,
       CAST(JSON_VALUE(l, '$.Quantity') AS FLOAT64) pedidas,
       IF(q.cancelled = 'tNO' AND JSON_VALUE(l, '$.LineStatus') = 'bost_Open',
          CAST(JSON_VALUE(l, '$.RemainingOpenQuantity') AS FLOAT64), 0) abiertas,
       IFNULL(p.u, 0) pasadas
FROM \`${DATASET}.sap_quotations_raw\` q, UNNEST(JSON_QUERY_ARRAY(q.lines_json)) l
LEFT JOIN pasadas p
  ON p.entry = q.doc_entry AND p.linea = CAST(JSON_VALUE(l, '$.LineNum') AS INT64)
WHERE q.doc_entry IN UNNEST(@entries)`;

/** Stock neto del depósito 11, por código en mayúsculas. */
function stockDep11(breakdown) {
  const out = new Map();
  for (const [code, whs] of Object.entries(breakdown || {})) {
    out.set(norm(code), num(whs && whs['11']));
  }
  return out;
}

/** Filas de SQL_OFERTAS → Map docEntry → oferta con sus totales por producto. */
function agruparOfertas(filas) {
  const out = new Map();
  for (const f of filas) {
    const entry = num(f.doc_entry);
    if (!out.has(entry)) {
      out.set(entry, {
        docNum: f.doc_num,
        cancelada: f.cancelled !== 'tNO',
        actualizada: f.actualizada || '',
        pedidas: 0,
        abiertas: new Map(),
        afuera: new Map(),
      });
    }
    const o = out.get(entry);
    const sku = norm(f.sku);
    const abiertas = num(f.abiertas);
    o.pedidas += num(f.pedidas);
    o.abiertas.set(sku, num(o.abiertas.get(sku)) + abiertas);
    const afuera = num(f.pedidas) - abiertas - num(f.pasadas);
    if (afuera > 0) o.afuera.set(sku, num(o.afuera.get(sku)) + afuera);
  }
  return out;
}

/**
 * @param {object} d
 * @param {Map<string, number>} d.stock
 * @param {any[]} d.pedidos pedidos abiertos
 * @param {Map<number, any> | null} d.ofertas null si no se pudo leer SAP
 * @param {(linea: any, pedido: any) => boolean} d.asigReserva regla del servidor
 * @param {string} d.cerradasDesde AAAA-MM-DD; última actualización de la oferta en SAP
 */
function analizar({ stock, pedidos, ofertas, asigReserva, cerradasDesde }) {
  const porSku = new Map();
  const asigFuera = [];
  const incompletas = [];
  const incompletasViejas = { ofertas: 0, unidades: 0 };
  let atrasadasEnApp = 0;

  const anotar = (sku, campo, cliente) => {
    if (!porSku.has(sku)) porSku.set(sku, { asig: 0, oferta: 0, clientes: [] });
    const s = porSku.get(sku);
    s[campo] += cliente.qty;
    s.clientes.push(cliente);
  };

  for (const p of pedidos) {
    const t = p.transferidoSAP || {};
    const oferta = (ofertas && ofertas.get(num(t.docEntry))) || null;
    const quien = {
      cliente: p.clientName || '(sin nombre)',
      orden: p.orderNumber || null,
      oferta: (oferta && oferta.docNum) || t.docNum || null,
    };
    const confirmadas = new Map();

    for (const l of Array.isArray(p.lines) ? p.lines : []) {
      const sku = norm(l && l.code);
      const qty = num(l && l.qtyOpen);
      if (!sku || qty <= 0) continue;
      if (l.state === 'confirmed') {
        confirmadas.set(sku, num(confirmadas.get(sku)) + qty);
      } else if (l.state === 'ASIG') {
        if (asigReserva(l, p)) anotar(sku, 'asig', { ...quien, tipo: 'asignada', qty });
        else {
          const motivo = l.enTransito === true ? 'en tránsito' : 'reserva vencida';
          asigFuera.push({ ...quien, sku, qty, motivo });
        }
      }
    }

    for (const [sku, qty] of confirmadas) {
      let abiertas;
      if (oferta && oferta.abiertas.has(sku)) {
        abiertas = Math.min(qty, oferta.abiertas.get(sku));
        // Con orden ya vinculada es lo normal: la app espera la factura.
        if (t.orderDocEntry == null) atrasadasEnApp += qty - abiertas;
      } else {
        // Sin dato de SAP: si ya hay orden, SAP la descontó del stock.
        abiertas = t.orderDocEntry == null ? qty : 0;
      }
      if (abiertas > 0) anotar(sku, 'oferta', { ...quien, tipo: 'oferta', qty: abiertas });
    }

    if (oferta && oferta.afuera.size > 0) {
      const lineas = [...oferta.afuera].map(([sku, qty]) => ({ sku, qty }));
      const afuera = sumar(lineas, 'qty');
      if (oferta.actualizada < cerradasDesde) {
        incompletasViejas.ofertas++;
        incompletasViejas.unidades += afuera;
      } else {
        incompletas.push({
          ...quien,
          cancelada: oferta.cancelada,
          pedidas: oferta.pedidas,
          afuera,
          lineas: lineas.sort((a, b) => b.qty - a.qty),
        });
      }
    }
  }

  const riesgo = [];
  for (const [sku, s] of porSku) {
    const libre = num(stock.get(sku));
    const faltan = s.asig + s.oferta - libre;
    if (faltan > 0) riesgo.push({ sku, stock: libre, ...s, faltan });
  }
  riesgo.sort((a, b) => b.faltan - a.faltan);
  incompletas.sort((a, b) => b.afuera - a.afuera);
  return {
    riesgo,
    incompletas,
    incompletasViejas,
    asigFuera,
    atrasadasEnApp,
    sapLeido: !!ofertas,
  };
}

/** Solo totales: esto queda en el registro público de GitHub. */
function resumenPublico(r) {
  return [
    `Productos con más prometido que stock: ${r.riesgo.length} (${sumar(r.riesgo, 'faltan')} unidades)`,
    `Ofertas cerradas con unidades afuera, últimos ${DIAS_INCOMPLETAS} días: ${r.incompletas.length} (${sumar(r.incompletas, 'afuera')} unidades)`,
    `Anteriores: ${r.incompletasViejas.ofertas} (${r.incompletasViejas.unidades} unidades)`,
    `Asignadas que no ocupan depósito: ${sumar(r.asigFuera, 'qty')} unidades`,
    `Unidades que la app ve abiertas y SAP ya cerró: ${r.atrasadasEnApp}`,
    `Ofertas de SAP leídas: ${r.sapLeido ? 'sí' : 'NO'}`,
  ].join('\n');
}

const esc = (v) =>
  String(v ?? '-').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function tabla(titulo, columnas, filas) {
  if (!filas.length) return `<h3>${esc(titulo)}</h3><p>Nada para mostrar.</p>`;
  const fila = (tag, celdas) =>
    `<tr>${celdas.map((c) => `<${tag} align="left">${c}</${tag}>`).join('')}</tr>`;
  return (
    `<h3>${esc(titulo)}</h3><table border="1" cellpadding="5" style="border-collapse:collapse">` +
    fila('th', columnas.map(esc)) +
    filas.map((f) => fila('td', f)).join('') +
    '</table>'
  );
}

function renderHtml(r, { stockAt, ofertasAt }) {
  const doc = (x) => `orden ${esc(x.orden)}, oferta ${esc(x.oferta)}`;
  return [
    '<div style="font-family:Arial,sans-serif;font-size:14px">',
    '<h2>Sobreasignación y ofertas incompletas</h2>',
    `<p>Stock: ${esc(stockAt)}. Ofertas de SAP: ${esc(ofertasAt)}.</p>`,
    r.sapLeido
      ? ''
      : '<p><b>No se pudieron leer las ofertas de SAP.</b> Puede haber falsas alarmas y no se revisaron ofertas incompletas.</p>',
    tabla(
      `Falta stock: ${sumar(r.riesgo, 'faltan')} unidades`,
      ['Producto', 'Libre dep. 11', 'Asignadas', 'En ofertas', 'Faltan', 'Clientes'],
      r.riesgo.map((x) => [
        esc(x.sku),
        x.stock,
        x.asig,
        x.oferta,
        `<b>${x.faltan}</b>`,
        x.clientes.map((c) => `${esc(c.cliente)}: ${c.qty} ${c.tipo} (${doc(c)})`).join('<br>'),
      ])
    ),
    tabla(
      `Ofertas cerradas con unidades afuera, últimos ${DIAS_INCOMPLETAS} días: ${sumar(r.incompletas, 'afuera')} unidades`,
      ['Cliente', 'Documento', 'Estado', 'Afuera', 'Detalle'],
      r.incompletas.map((x) => [
        esc(x.cliente),
        doc(x),
        x.cancelada ? 'cancelada' : 'cerrada',
        `<b>${x.afuera}</b> de ${x.pedidas}`,
        x.lineas.map((l) => `${esc(l.sku)}: ${l.qty}`).join('<br>'),
      ])
    ),
    `<p>Más viejas: ${r.incompletasViejas.ofertas} ofertas, ${r.incompletasViejas.unidades} unidades.</p>`,
    tabla(
      'Asignadas que no ocupan depósito 11',
      ['Producto', 'Unidades', 'Motivo', 'Cliente'],
      r.asigFuera.map((x) => [esc(x.sku), x.qty, x.motivo, `${esc(x.cliente)} (${doc(x)})`])
    ),
    `<p>Unidades que la app ve abiertas y SAP ya cerró: ${r.atrasadasEnApp}.</p></div>`,
  ].join('\n');
}

async function leerOfertas(entries) {
  if (!entries.length) return { ofertas: new Map(), leida: null };
  const { BigQuery } = require('../../functions/node_modules/@google-cloud/bigquery');
  const [filas] = await new BigQuery({ projectId: PROJECT }).query({
    query: SQL_OFERTAS,
    location: 'southamerica-east1',
    params: { entries },
  });
  return { ofertas: agruparOfertas(filas), leida: filas.length ? filas[0].leida : null };
}

async function enviarMail(html, asunto) {
  const { GMAIL_APP_PASSWORD, MAIL_FROM, MAIL_TO } = process.env;
  if (!GMAIL_APP_PASSWORD || !MAIL_FROM || !MAIL_TO) throw new Error('faltan datos del mail');
  const nodemailer = require('../../functions/node_modules/nodemailer');
  await nodemailer
    .createTransport({ service: 'gmail', auth: { user: MAIL_FROM, pass: GMAIL_APP_PASSWORD } })
    .sendMail({ from: MAIL_FROM, to: MAIL_TO, subject: asunto, html });
}

/**
 * Totales para el Panel de Control. El repositorio es público y el panel lo ven
 * los internos: solo números, sin clientes ni productos.
 */
function hallazgosPanel(r, at) {
  const productos = r.riesgo.length;
  const ofertas = r.incompletas.length;
  const unidadesFaltan = sumar(r.riesgo, 'faltan');
  const partes = [];
  if (productos)
    partes.push(`${productos} productos con más prometido que stock (${unidadesFaltan} u.)`);
  if (ofertas) partes.push(`${ofertas} ofertas cerradas con unidades afuera`);
  if (!r.sapLeido) partes.push('No se pudieron leer las ofertas de SAP');
  return {
    at,
    total: productos + ofertas + (r.sapLeido ? 0 : 1),
    productos,
    unidadesFaltan,
    ofertasIncompletas: ofertas,
    sapLeido: !!r.sapLeido,
    texto: partes.join(' · ') || 'Sin novedades',
  };
}

async function main() {
  const args = process.argv.slice(2);
  const ruta = (args.find((a) => a.startsWith('--html=')) || '').slice(7);
  const admin = require('../../functions/node_modules/firebase-admin');
  if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
  const db = admin.firestore();
  const { lineReservesStockFisico } = await import(
    '../../functions/core/collect-asignadas-confirmadas-from-pedidos.js'
  );

  const foto = (await db.doc('app_config/stock_snapshot').get()).data();
  if (!foto || !foto.warehouseBreakdown) throw new Error('la foto de stock no tiene depósitos');
  const snap = await db.collection('pedidos').where('closedAt', '==', null).get();
  const pedidos = snap.docs.map((d) => d.data());

  const entries = [...new Set(pedidos.map((p) => num(p.transferidoSAP?.docEntry)))].filter(
    (n) => n > 0
  );
  let sap = { ofertas: null, leida: null };
  try {
    sap = await leerOfertas(entries);
  } catch (e) {
    console.log(`::warning::No se pudieron leer las ofertas de SAP (código ${e?.code ?? '?'})`);
  }

  const ahora = Date.now();
  const r = analizar({
    stock: stockDep11(JSON.parse(foto.warehouseBreakdown)),
    pedidos,
    ofertas: sap.ofertas,
    asigReserva: (l, p) => lineReservesStockFisico(l, p, ahora),
    cerradasDesde: new Date(ahora - DIAS_INCOMPLETAS * 86400000).toISOString().slice(0, 10),
  });
  console.log(resumenPublico(r));

  const stockAt = foto.updatedAt?.toDate ? foto.updatedAt.toDate().toISOString() : foto.updatedAt;
  const html = renderHtml(r, { stockAt, ofertasAt: sap.leida });
  if (ruta) require('node:fs').writeFileSync(ruta, html, 'utf8');

  const hayNovedad = r.riesgo.length > 0 || r.incompletas.length > 0 || !r.sapLeido;
  if (hayNovedad && args.includes('--mail')) {
    await enviarMail(
      html,
      `[APP VENDEDORES] Faltan ${sumar(r.riesgo, 'faltan')} unidades; ${r.incompletas.length} ofertas incompletas`
    );
    console.log('Detalle enviado por mail.');
  }
  if (args.includes('--panel')) {
    // merge: el reloj de GitHub escribe el resto de la fila sin borrar esto.
    await db.doc('app_config/sync_status').set(
      { syncs: { ghControlAsignacion: { hallazgos: hallazgosPanel(r, new Date().toISOString()) } } },
      { merge: true }
    );
    console.log('Totales enviados al Panel de Control.');
  }
  return 0;
}

module.exports = {
  agruparOfertas,
  analizar,
  hallazgosPanel,
  renderHtml,
  resumenPublico,
  stockDep11,
};

if (require.main === module) {
  main().then(process.exit, (e) => {
    // Sin el mensaje completo: podría traer datos y este registro es público.
    console.error(`::error::La auditoría falló (${e?.name ?? 'Error'}, código ${e?.code ?? '-'})`);
    if (!process.env.GITHUB_ACTIONS) console.error(e);
    process.exit(2);
  });
}
