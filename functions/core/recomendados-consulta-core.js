// @ts-check
/**
 * Pedidos recomendados: lo que pide la pantalla.
 *
 *   lista    los clientes de la cartera de quien consulta, con sus dos pedidos
 *   detalle  uno de los dos (`tipo`: historial o zona), con el stock y el precio de este momento
 *   enviar   lo pasa a la lista de espera, revisado otra vez
 *   resumen  lo enviado y lo facturado este mes
 *
 * El alcance lo decide el servidor con el rol guardado, nunca el navegador.
 * No reserva stock ni escribe en SAP.
 */
import { resolveAlcance } from './pedidos-del-mes-core.js';
import { puedeVerRecomendados } from './recomendados-acceso.js';
import { diasEntre, normalizarConfig, TIPOS } from './recomendados-core.js';
import { hoyArgentina, mapa, prepararPendientes, prepararPrecios } from './recomendados-datos.js';
import { COLECCION_EVENTOS, enviarRecomendado } from './recomendados-enviar-core.js';
import { medirRecomendados } from './recomendados-medicion-core.js';
import { COLECCION, DIAS_VIGENCIA } from './recomendados-nocturno-core.js';
import { textoFijo } from './recomendados-textos-core.js';

/** @typedef {import('./recomendados-core.js').Linea} Linea */

function mkErr(/** @type {string} */ code, /** @type {string} */ message) {
  return Object.assign(new Error(message), { code });
}

/** SAP tiene algunos códigos en minúsculas; los pedidos los guardan en mayúsculas. */
const porCodigo = (/** @type {any} */ m) =>
  Object.fromEntries(Object.entries(mapa(m)).map(([k, v]) => [k.trim().toUpperCase(), v]));

/**
 * Pone el pedido al día: saca lo que ya no tiene stock o precio y lo que el
 * cliente pidió después, baja cantidades y, si quedó por debajo del mínimo,
 * completa con los suplentes.
 * @param {{ lineas: Linea[], suplentes: Linea[], libre: (sku: string) => number,
 *   precio: (sku: string) => number, pendientes: Set<string>, minimoArs: number }} x
 */
export function ponerAlDia({ lineas, suplentes, libre, precio, pendientes, minimoArs }) {
  const revisar = (/** @type {Linea} */ l) => {
    const disponible = libre(l.sku);
    const p = precio(l.sku);
    const cantidad = Math.min(l.cantidad, disponible);
    if (pendientes.has(l.sku) || !(p > 0) || cantidad < 1) return null;
    return { ...l, cantidad, precio: p, importe: cantidad * p, libre: disponible };
  };
  const quedan = lineas.map(revisar).filter((l) => l !== null);
  const quitados = lineas.length - quedan.length;
  let total = quedan.reduce((s, l) => s + l.importe, 0);
  for (const s of suplentes) {
    if (total >= minimoArs) break;
    const l = revisar(s);
    if (!l) continue;
    quedan.push(l);
    total += l.importe;
  }
  return { lineas: quedan, total, quitados };
}

/**
 * @param {{
 *   db: any,
 *   getUserRole: (uid: string) => Promise<any>,
 *   stockEnVivo: (skus: string[]) => Promise<Record<string, number>|null>,
 *   facturadoDelMes: (data: { anio: number, mes: number }) => Promise<any>,
 *   now?: () => number,
 *   log?: (msg: string, extra?: any) => void,
 * }} deps
 * @param {{ auth: any, data: any }} req
 */
export async function consultarRecomendados(deps, { auth, data }) {
  if (!auth?.uid) throw mkErr('unauthenticated', 'login requerido');
  const { db } = deps;
  const ahora = (deps.now || Date.now)();
  const leer = async (/** @type {string} */ ruta) => (await db.doc(ruta).get()).data() || {};
  const [flags, config, rol] = await Promise.all([
    leer('app_config/feature_flags'),
    leer('app_config/recomendados_config'),
    deps.getUserRole(auth.uid),
  ]);
  if (!puedeVerRecomendados({ flags, config, rol: rol?.role, vendedor: rol?.vendor })) {
    throw mkErr('permission-denied', 'sección no habilitada para este usuario');
  }
  const alcance = resolveAlcance(rol);
  const carteras = alcance.vendedores || [alcance.vendedor];
  const hoy = hoyArgentina(ahora);
  const vigente = (/** @type {any} */ p) =>
    TIPOS.some((t) => p[t]) && diasEntre(String(p.fecha), hoy) <= DIAS_VIGENCIA;

  if (data?.accion === 'lista') {
    const col = db.collection(COLECCION);
    const q = alcance.nacional ? col : col.where('assignedVendor', 'in', carteras);
    const pedidos = (await q.get()).docs
      .map((/** @type {any} */ d) => d.data())
      .filter(vigente)
      .sort((/** @type {any} */ a, /** @type {any} */ b) => b.total - a.total);
    const breve = (/** @type {any} */ x) =>
      x
        ? { total: x.total, articulos: x.lineas.length, orden: x.enviado?.orderNumber ?? null }
        : null;
    return {
      calculadoAt: pedidos.reduce(
        (/** @type {string} */ m, /** @type {any} */ p) => (p.calculadoAt > m ? p.calculadoAt : m),
        ''
      ),
      pedidos: pedidos.map((/** @type {any} */ p) => ({
        cardCode: p.cardCode,
        nombre: p.nombre,
        razonSocial: p.razonSocial,
        localidad: p.localidad,
        provincia: p.provincia,
        vendedor: p.assignedVendor,
        clienteNuevo: p.clienteNuevo === true,
        historial: breve(p.historial),
        zona: breve(p.zona),
      })),
    };
  }

  if (data?.accion === 'resumen') {
    const [anio, mes] = hoy.split('-').map(Number);
    const anterior = mes === 1 ? { anio: anio - 1, mes: 12 } : { anio, mes: mes - 1 };
    const envios = (
      await db.collection(COLECCION_EVENTOS).where('tipo', '==', 'enviado').get()
    ).docs
      .map((/** @type {any} */ d) => d.data())
      .filter(
        (/** @type {any} */ e) =>
          e.estado === 'enviado' && (alcance.nacional || carteras.includes(e.assignedVendor))
      );
    if (!envios.length) return { enviados: 0, montoEnviado: 0, pedidosFacturados: 0, facturado: 0 };
    // El mes anterior también: un pedido pudo facturarse en dos partes.
    const [actual, previo, conMarca] = await Promise.all([
      deps.facturadoDelMes({ anio, mes }),
      deps.facturadoDelMes(anterior),
      // Al confirmar, el pedido se lleva la marca de la orden. Facturado sigue
      // existiendo; si se elimina o vuelve a la espera, deja de contar.
      db.collection('pedidos').where('recomendados', '!=', null).get(),
    ]);
    const confirmados = new Set(
      conMarca.docs.flatMap((/** @type {any} */ d) =>
        d.data().recomendados.map((/** @type {any} */ m) => m.recId)
      )
    );
    return {
      ...medirRecomendados({
        envios,
        clientes: [...actual.clientes, ...previo.clientes],
        mes: hoy.slice(0, 7),
        confirmados,
      }),
      totalDelMes: actual.kpis.ars,
    };
  }

  if (data?.accion !== 'detalle' && data?.accion !== 'enviar')
    throw mkErr('invalid-argument', 'acción desconocida');
  const cardCode = String(data.cardCode || '').trim();
  if (!/^[\w.-]{1,30}$/.test(cardCode)) throw mkErr('invalid-argument', 'cliente inválido');
  const { tipo } = data;
  if (!TIPOS.includes(tipo)) throw mkErr('invalid-argument', 'tipo de pedido desconocido');
  const p = (await db.doc(`${COLECCION}/${cardCode}`).get()).data();
  // La misma respuesta si no existe o es de otro: no revela carteras ajenas.
  if (!p || !vigente(p) || !(alcance.nacional || carteras.includes(p.assignedVendor))) {
    throw mkErr('not-found', 'no hay un pedido recomendado para este cliente');
  }
  const parte = p[tipo];
  if (!parte) throw mkErr('not-found', 'no hay un pedido recomendado para este cliente');
  const cabeza = {
    cardCode,
    tipo,
    recId: parte.recId,
    nombre: p.nombre,
    razonSocial: p.razonSocial,
    localidad: p.localidad,
    vendedor: p.assignedVendor,
    clienteNuevo: p.clienteNuevo === true,
  };
  if (parte.enviado) {
    const { lineas, total } = await leer(`${COLECCION_EVENTOS}/${parte.recId}-enviado`);
    const { orderNumber: orden, sumado } = parte.enviado;
    return { ...cabeza, ok: true, orden, sumado, lineas, total };
  }
  const deCliente = async (/** @type {any} */ q) =>
    (await q.where('clientCardCode', '==', cardCode).get()).docs.map((/** @type {any} */ d) =>
      d.data()
    );
  const skus = [...parte.lineas, ...parte.suplentes].map((/** @type {Linea} */ l) => l.sku);
  const [snapshot, lista, temporal, pedidos, espera, vivo] = await Promise.all([
    leer('app_config/stock_snapshot'),
    leer('app_config/price_list'),
    leer('app_config/price_list_temporal'),
    deCliente(db.collection('pedidos').where('closedAt', '==', null)),
    deCliente(db.collection('revision_waitlist')),
    deps.stockEnVivo(skus).catch(() => null),
  ]);
  const deposito = porCodigo(snapshot.warehouseBreakdown);
  const asignado = porCodigo(snapshot.asignadasBySku);
  const confirmado = porCodigo(snapshot.confirmadasBySku);
  const bloqueados = porCodigo(snapshot.preLanzamientoBySku);
  const precios = prepararPrecios(lista.prices, temporal.prices);
  const { minimoArs, minimoArticulos } = normalizarConfig(config);
  const r = ponerAlDia({
    lineas: parte.lineas,
    suplentes: parte.suplentes,
    libre: (sku) => {
      if (sku in bloqueados) return 0;
      const fisico = Number(vivo?.[sku] ?? deposito[sku]?.['11']) || 0;
      const reservado = (Number(asignado[sku]) || 0) + (Number(confirmado[sku]) || 0);
      return Math.max(0, Math.floor(fisico - reservado));
    },
    precio: (sku) => precios.get(sku) || 0,
    pendientes: prepararPendientes({ pedidos, espera, snapshot }).get(cardCode) || new Set(),
    minimoArs,
  });

  if (data.accion === 'enviar') {
    const rolActual = String(rol.role).toLowerCase();
    const enviado = await enviarRecomendado(
      { db, now: ahora },
      { auth, rol: rolActual, pedido: p, tipo, actual: r, visto: data.total, fecha: hoy }
    );
    if (enviado.ok || !('cambio' in enviado)) return enviado;
  }

  try {
    await db.doc(`${COLECCION_EVENTOS}/${parte.recId}-vista-${auth.uid}`).set({
      tipo: 'vista',
      origen: tipo,
      recId: parte.recId,
      cardCode,
      assignedVendor: p.assignedVendor,
      uid: auth.uid,
      rol: String(rol.role).toLowerCase(),
      at: new Date(ahora).toISOString(),
    });
  } catch {
    deps.log?.('[recomendados] no se guardó la marca de visto');
  }

  return {
    ...cabeza,
    // Si cambió la lista, el texto guardado puede nombrar algo que ya no está.
    texto: r.quitados > 0 ? textoFijo(r.lineas) : parte.texto,
    lineas: r.lineas.map((l) => ({
      sku: l.sku,
      desc: l.desc,
      cantidad: l.cantidad,
      precio: l.precio,
      importe: l.importe,
      motivo: l.motivo,
      libre: l.libre,
    })),
    total: r.total,
    minimoArs,
    minimoArticulos,
    bajoElMinimo: r.total < minimoArs,
    bajoPorStock: r.total < parte.total,
    stockEnVivo: vivo !== null,
    // Solo al enviar: lo que veía ya no es lo que hay, se muestra de nuevo.
    cambio: data.accion === 'enviar',
  };
}
