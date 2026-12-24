// @ts-check
/**
 * Pedidos recomendados: pasar el pedido a la lista de espera.
 *
 * Las líneas las arma el servidor con el stock de este momento; el navegador
 * solo dice qué cliente y qué total estaba viendo. La orden la guarda
 * `guardarCargaEsperaCore`: si el cliente ya tiene una abierta, se suma ahí.
 * No reserva stock ni escribe en SAP.
 */
import { guardarCargaEsperaCore } from './guardar-carga-espera-core.js';
import { resolveClientVendorServerSide } from './resolve-client-vendor-core.js';

export const COLECCION_EVENTOS = 'pedidos_recomendados_eventos';

const NO_SE_PUDO = 'No pudimos enviar el pedido. Volvé a intentar; si sigue, avisale a Mariano.';
const EN_CURSO = 'Este pedido ya se está enviando. Esperá un minuto y volvé a abrirlo.';
const YA_PEDIDOS =
  'El cliente ya pidió alguno de estos artículos. Volvé a la lista y abrí el pedido de nuevo.';
/** Más que lo que puede durar la función. */
const MS_EN_CURSO = 90 * 1000;

/** Entrega habitual del cliente, con los nombres de la orden en espera. */
function entregaHabitual(/** @type {any} */ d) {
  const t = (/** @type {unknown} */ v) => String(v || '');
  /** @type {Record<string, any>} */
  const detalles = {
    TRANSPORTISTA: {
      transportistaNombre: t(d?.transpNombre),
      transportistaDireccion: t(d?.transpDireccion),
      clienteDireccion: t(d?.clienteDireccion),
    },
    SUCURSAL: { sucursalDireccion: t(d?.sucursalDireccion) },
    RETIRO_DEPOSITO: {
      retiroNombre: t(d?.retiroNombre),
      retiroApellido: t(d?.retiroApellido),
      retiroDni: t(d?.retiroDni),
      retiroPatente: t(d?.retiroPatente),
    },
  };
  const tipo = t(d?.tipo);
  return { deliveryMethod: detalles[tipo] ? tipo : '', deliveryDetails: detalles[tipo] || {} };
}

/** Mismo contador que usa la app, +1 en transacción. */
async function reservarNumero(/** @type {any} */ db) {
  const ref = db.collection('counters').doc('orderNumber');
  return db.runTransaction(async (/** @type {any} */ tx) => {
    const value = (Number((await tx.get(ref)).data()?.value) || 0) + 1;
    tx.set(ref, { value, updatedAt: new Date() }, { merge: true });
    return String(value);
  });
}

/** Datos del cliente y del vendedor que lleva la orden. */
async function armarOrden(
  /** @type {any} */ db,
  /** @type {any} */ p,
  /** @type {any} */ auth,
  /** @type {any[]} */ lineas
) {
  // Las órdenes se identifican por la razón social, como en el resto de la app.
  const clientName = p.razonSocial || p.nombre;
  const [vendedor, master, rol] = await Promise.all([
    resolveClientVendorServerSide({
      fbDb: db,
      cardCode: p.cardCode,
      clientName,
      vendorKeyHint: p.assignedVendor,
    }),
    db.collection('client_master').where('sapCardCode', '==', p.cardCode).get(),
    db.collection('roles').doc(auth.uid).get(),
  ]);
  const entrega = master.docs
    .map((/** @type {any} */ d) => d.data().defaultDelivery)
    .find((/** @type {any} */ d) => d?.tipo);
  return {
    clientName,
    clientProvince: p.provincia || '',
    clientLocality: p.localidad || '',
    clientCardCode: p.cardCode,
    vendorAssigned: vendedor.vendorKey || p.assignedVendor,
    assignedVendorUid: vendedor.vendorUid || '',
    assignedVendorEmail: vendedor.vendorEmail || '',
    ownerDisplayName: auth.token?.name || auth.token?.email || '',
    ownerVendor: String(rol.data()?.vendor || ''),
    source: 'crear-manual',
    ...entregaHabitual(entrega),
    items: lineas.map((l) => ({ code: l.sku, desc: l.desc, qty: l.cantidad })),
  };
}

/**
 * @param {{ db: any, now: number }} deps
 * @param {{ auth: any, rol: string, pedido: any, tipo: 'historial'|'zona', actual: { lineas: any[], total: number }, visto: unknown, fecha: string }} x
 *   `pedido` es el guardado, `tipo` cuál de los dos y `actual` el revisado recién
 * @returns {Promise<{ ok: true, orden: string, sumado: boolean }
 *   | { ok: false, cambio: true } | { ok: false, mensaje: string }>}
 */
export async function enviarRecomendado(
  { db, now },
  { auth, rol, pedido: p, tipo, actual, visto, fecha }
) {
  const { recId } = p[tipo];
  const ref = db.collection(COLECCION_EVENTOS).doc(`${recId}-enviado`);
  const envioRef = db.collection('pedido_draft_locks').doc(`espera_${recId}`);
  const at = new Date(now).toISOString();
  const lineas = actual.lineas.map(({ sku, desc, cantidad, precio, importe, motivo }) => ({
    sku,
    desc,
    cantidad,
    precio,
    importe,
    motivo,
  }));
  const nuevo = {
    tipo: 'enviado',
    origen: tipo,
    estado: 'enviando',
    recId,
    cardCode: p.cardCode,
    assignedVendor: p.assignedVendor,
    uid: auth.uid,
    rol,
    fecha,
    at,
    total: actual.total,
    lineas,
  };
  // Un solo envío por pedido, aunque toquen dos veces o dos personas a la vez.
  const { evento, guardado, freno } = await db.runTransaction(async (/** @type {any} */ tx) => {
    const previo = (await tx.get(ref)).data();
    const envio = (await tx.get(envioRef)).data();
    // La orden ya se guardó: si el intento se cortó antes de anotarlo, se anota ahora.
    if (previo && envio) return { evento: previo, guardado: envio.respuesta };
    if (previo && now - Date.parse(previo.at) < MS_EN_CURSO) {
      return { freno: { ok: false, mensaje: EN_CURSO } };
    }
    if (!lineas.length || Number(visto) !== actual.total) {
      return { freno: { ok: false, cambio: true } };
    }
    tx.set(ref, nuevo);
    return { evento: nuevo, guardado: null };
  });
  if (freno) return freno;
  if (evento.estado === 'enviado') {
    return { ok: true, orden: evento.orderNumber, sumado: evento.sumado };
  }

  let numero = evento.orderNumber;
  let r = guardado;
  if (!r) {
    numero = await reservarNumero(db);
    await ref.set({ ...evento, orderNumber: numero });
    const orden = { ...(await armarOrden(db, p, auth, lineas)), orderNumber: numero };
    const recomendados = lineas.map((l) => ({ recId, sku: l.sku, qty: l.cantidad, at }));
    const guardar = (/** @type {string|null} */ unificarCon) =>
      guardarCargaEsperaCore(
        { fbDb: db, now: () => new Date(now), recomendados },
        {
          requestId: recId,
          sourceLabel: 'pedido_recomendado',
          orden,
          ...(unificarCon && { unificarCon }),
        },
        { uid: auth.uid, email: String(auth.token?.email || '').toLowerCase(), role: rol }
      );
    r = await guardar(null);
    // El cliente ya tiene una orden abierta: se suma a esa.
    if (r.errorCode === 'UNIFICAR_REQUERIDO') r = await guardar(r.data.waitlistId);
    if (!r.ok) {
      await ref.delete();
      const yaPedidos = String(r.errorCode).startsWith('BO_DECISION');
      return { ok: false, mensaje: yaPedidos ? YA_PEDIDOS : r.message || NO_SE_PUDO };
    }
  }

  const sumado = r.unified === true;
  const orderNumber = String((sumado ? r.targetOrderNumber : null) ?? numero ?? '');
  await ref.set({ ...evento, orderNumber, sumado, estado: 'enviado', waitlistId: r.waitlistId });
  await db
    .collection('pedidos_recomendados')
    .doc(p.cardCode)
    .update({ [`${tipo}.enviado`]: { at: evento.at, orderNumber, sumado } });
  return { ok: true, orden: orderNumber, sumado };
}
