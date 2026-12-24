// @ts-check
/**
 * Aviso por mail cuando un vendedor externo carga un pedido en Lista de espera.
 *
 * Antes dependía solo de un workflow de GitHub programado cada 5 minutos, que
 * en la práctica corría una o dos veces por día. Ese workflow
 * (scripts/notify_waitlist_new.py) queda como respaldo: los dos respetan
 * `notifiedEmailAt`, así que lo que avisa uno no lo repite el otro.
 *
 * A quién avisar sale de `roles` (pareja interna del vendedor), no de una lista
 * de correos: un correo escrito distinto no deja a nadie sin avisos.
 */

const APP_URL = 'https://shimano-arg.github.io/app-vendedores/';

/** El navegador sube el Excel después de crear la orden: se le da este margen. */
const ESPERA_EXCEL_PASOS = 9;
const ESPERA_EXCEL_MS = 5000;

/** Esperas antes de cada intento de envío. */
const ESPERAS_ENVIO_MS = [0, 5000, 15000];

/** Si una corrida se corta a mitad, pasado este tiempo otra puede retomar. */
const RESERVA_MS = 3 * 60 * 1000;

/**
 * @typedef {Object} Mail
 * @property {string[]} to
 * @property {string} subject
 * @property {string} text
 * @property {string} html
 * @property {Array<{filename: string, content: any}>} attachments
 *
 * @typedef {Object} NotifyWaitlistDeps
 * @property {any} db Firestore Admin.
 * @property {string} gerente Correo que recibe todos los avisos.
 * @property {(mail: Mail) => Promise<unknown>} enviar
 * @property {(ruta: string) => Promise<any>} bajarExcel
 * @property {(ms: number) => Promise<unknown>} sleep
 * @property {() => number} now
 * @property {() => unknown} serverTimestamp
 * @property {(msg: string, extra?: Record<string, unknown>) => void} log
 */

/** @param {unknown} s */
function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** @param {unknown} s */
function unaLinea(s) {
  return String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** @param {any} createdAt */
function fechaArgentina(createdAt) {
  const d = typeof createdAt?.toDate === 'function' ? createdAt.toDate() : null;
  if (!d) return '-';
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('es-AR', {
      timeZone: 'America/Argentina/Buenos_Aires',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value])
  );
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
}

/**
 * La ruta la escribe el navegador: solo se adjunta el Excel de esta misma orden,
 * nunca otro archivo del almacenamiento.
 *
 * @param {unknown} ruta
 * @param {string} ownerUid
 * @param {string} waitlistId
 */
export function rutaExcelValida(ruta, ownerUid, waitlistId) {
  return (
    ruta === `waitlist-excels/${ownerUid}/${waitlistId}.xlsx` ||
    ruta === `waitlist-excels/${waitlistId}.xlsx`
  );
}

/**
 * @param {string} vendedor
 * @param {any} orden
 * @returns {{subject: string, text: string, html: string}}
 */
export function buildWaitlistEmail(vendedor, orden) {
  const cliente = unaLinea(orden.clientName) || 'sin nombre';
  const ubicacion = unaLinea(`${orden.clientLocality || ''} ${orden.clientProvince || ''}`) || '-';
  const items = Array.isArray(orden.items) ? orden.items : [];
  const unidades = items.reduce(
    (/** @type {number} */ n, /** @type {any} */ it) => n + (Number(it?.qty) || 0),
    0
  );
  const detalle = [
    ['Cliente', cliente],
    ['Ubicacion', ubicacion],
    ['Cargado', `${fechaArgentina(orden.createdAt)} (AR)`],
    ['Items', `${items.length} SKUs / ${unidades} unidades`],
  ];
  const aviso = `EL VENDEDOR ${vendedor} CARGO UN PEDIDO DE "${cliente}" Y ESTA EN LA LISTA DE ESPERA PARA SU CONTROL.`;
  const filas = detalle
    .map(
      ([k, v]) =>
        `<tr><td style="color:#64748b;padding:4px 0;width:110px">${k}:</td><td style="font-weight:700">${escapeHtml(v)}</td></tr>`
    )
    .join('');
  return {
    subject: `[Shimano App] ${vendedor} cargo un pedido en espera de ${cliente}`,
    text: `${aviso}\n\nDetalle:\n${detalle.map(([k, v]) => `  ${k}: ${v}`).join('\n')}\n\nRevisar en la app: ${APP_URL}\n`,
    html:
      '<!DOCTYPE html><html><head><meta charset="utf-8"></head>' +
      '<body style="margin:0;padding:20px 0;font-family:Arial,Helvetica,sans-serif;background:#f5f7fa;color:#0f172a">' +
      '<table role="presentation" align="center" width="560" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:8px">' +
      '<tr><td style="background:#1F3864;padding:18px 24px;color:#fff;font-size:16px;font-weight:800">SHIMANO - APP VENDEDORES</td></tr>' +
      '<tr><td style="padding:22px 24px;font-size:14px;line-height:1.5">' +
      `<div style="background:#D9E1F2;border-left:4px solid #00A9E0;padding:14px 16px;font-weight:700;color:#1F3864">${escapeHtml(aviso)}</div>` +
      `<table role="presentation" width="100%" style="margin-top:16px;font-size:13px">${filas}</table>` +
      `<div style="margin-top:22px;text-align:center"><a href="${APP_URL}" style="display:inline-block;background:#00A9E0;color:#fff;text-decoration:none;padding:12px 24px;border-radius:6px;font-weight:700;font-size:13px">Revisar en la App</a></div>` +
      '</td></tr>' +
      '<tr><td style="padding:14px 24px;background:#f8fafc;color:#64748b;font-size:11px">' +
      'Este mail es automatico. Se envia cuando un vendedor externo carga un pedido en la lista de espera. ' +
      'Si se cargo via Excel, va adjunto el archivo original.</td></tr></table></body></html>',
  };
}

/**
 * Vendedor externo que cargó la orden y correo de su pareja interna.
 * Devuelve null si no corresponde avisar.
 *
 * @param {any} db
 * @param {unknown} ownerUid
 * @returns {Promise<{nombre: string, interno: string | null} | null>}
 */
async function resolverVendedor(db, ownerUid) {
  if (typeof ownerUid !== 'string' || !ownerUid || ownerUid.includes('/')) return null;
  const snap = await db.doc(`roles/${ownerUid}`).get();
  const rol = snap.exists ? snap.data() || {} : {};
  // Las cuentas de prueba automatizada usan el prefijo `pruebas.`.
  if (rol.role !== 'vendedor' || String(rol.email || '').startsWith('pruebas.')) return null;
  const nombre = unaLinea(rol.vendor).split(' ')[0].toUpperCase() || 'EXTERNO';
  if (!rol.internalPartnerUid) return { nombre, interno: null };
  const pareja = await db.doc(`roles/${rol.internalPartnerUid}`).get();
  const p = pareja.exists ? pareja.data() || {} : {};
  return { nombre, interno: p.role === 'interno' && p.email ? p.email : null };
}

/**
 * @param {string} waitlistId
 * @param {NotifyWaitlistDeps} deps
 * @returns {Promise<{result: 'enviado' | 'ya_avisado' | 'no_corresponde' | 'borrado' | 'fallo_envio', adjunto?: boolean}>}
 */
export async function notifyWaitlistCreated(waitlistId, deps) {
  const { db, log } = deps;
  const ref = db.doc(`revision_waitlist/${waitlistId}`);

  let snap = await ref.get();
  if (!snap.exists) return { result: 'borrado' };
  let orden = snap.data() || {};
  if (orden.notifiedEmailAt) return { result: 'ya_avisado' };

  const vendedor = await resolverVendedor(db, orden.ownerUid);
  if (!vendedor) return { result: 'no_corresponde' };

  // Solo las órdenes de Revisión Excel se guardan sin `source`; son las únicas
  // que pueden traer un archivo.
  for (let i = 0; i < ESPERA_EXCEL_PASOS && !orden.source && !orden.sourceExcelPath; i++) {
    await deps.sleep(ESPERA_EXCEL_MS);
    snap = await ref.get();
    if (!snap.exists) return { result: 'borrado' };
    orden = snap.data() || {};
  }

  // Firestore puede entregar el mismo evento dos veces: avisa el que reserva.
  const reservada = await db.runTransaction(async (/** @type {any} */ tx) => {
    const s = await tx.get(ref);
    const d = s.exists ? s.data() || {} : null;
    if (!d || d.notifiedEmailAt) return false;
    if (deps.now() - (Number(d.notifiedEmailClaimMs) || 0) < RESERVA_MS) return false;
    tx.update(ref, { notifiedEmailClaimMs: deps.now() });
    return true;
  });
  if (!reservada) return { result: 'ya_avisado' };

  /** @type {Mail['attachments']} */
  const attachments = [];
  if (rutaExcelValida(orden.sourceExcelPath, orden.ownerUid, waitlistId)) {
    try {
      attachments.push({
        filename: unaLinea(orden.sourceExcelName) || 'pedido.xlsx',
        content: await deps.bajarExcel(orden.sourceExcelPath),
      });
    } catch (_e) {
      log('[notify-waitlist] no se pudo bajar el Excel, se avisa sin adjunto', { waitlistId });
    }
  }

  const to = [...new Set([deps.gerente, vendedor.interno].filter(Boolean))].map(String);
  const mail = { to, ...buildWaitlistEmail(vendedor.nombre, orden), attachments };

  let enviado = false;
  for (const espera of ESPERAS_ENVIO_MS) {
    if (espera) await deps.sleep(espera);
    try {
      await deps.enviar(mail);
      enviado = true;
      break;
    } catch (e) {
      // Solo el código: el mensaje del proveedor puede traer direcciones.
      const code = String(/** @type {any} */ (e)?.code || 'error');
      log('[notify-waitlist] fallo el envio', { waitlistId, code });
    }
  }
  if (!enviado) {
    // Queda sin marcar: lo retoma el workflow de respaldo.
    await ref.update({ notifiedEmailClaimMs: null });
    return { result: 'fallo_envio' };
  }

  await ref.update({
    notifiedEmailAt: deps.serverTimestamp(),
    notifiedEmailTo: to,
    notifiedEmailVde: vendedor.nombre,
    notifiedEmailHasAttachment: attachments.length > 0,
  });
  log('[notify-waitlist] enviado', { waitlistId, adjunto: attachments.length > 0 });
  return { result: 'enviado', adjunto: attachments.length > 0 };
}
