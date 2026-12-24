// @ts-check
/**
 * Plan de demanda: lo que responde planDemandaCF.
 *
 * El navegador no lee ni escribe las colecciones del módulo: todo pasa por acá.
 * La clave del vendedor sale siempre de roles/{uid}, nunca de lo que manda la app.
 */
import { accesoPlanDemanda, normalizarConfigPlan } from './plan-demanda-acceso.js';
import { mesesHorizonte, normalizarVendorKey } from './plan-demanda-core.js';
import { hoyArgentina } from './recomendados-datos.js';

const PLAN = 'plan_demanda';
const CAMBIOS = 'plan_demanda_cambios';
const REFERENCIA = 'plan_demanda_referencia';
// Sin '_' al principio o al final ni '__': el id es `${clave}__${código}` y no
// puede quedar ambiguo con la clave de otro vendedor.
const CODIGO = /^(?!_)(?!.*__)(?!.*_$)[A-Z0-9._-]{1,40}$/;
const TOPE = 99999;

/** @param {string} code @param {string} message */
function mkErr(code, message) {
  return Object.assign(new Error(message), { code });
}

/** @param {unknown} v */
function codigoArticulo(v) {
  const c = String(v ?? '')
    .trim()
    .toUpperCase();
  if (!CODIGO.test(c)) throw mkErr('invalid-argument', 'código de artículo inválido');
  return c;
}

/**
 * @param {{ db: any, getUserRole: (uid: string) => Promise<any>, now?: () => number }} deps
 * @param {{ auth: { uid: string } | null | undefined, data: any }} req
 */
export async function consultarPlanDemanda(deps, { auth, data }) {
  if (!auth?.uid) throw mkErr('unauthenticated', 'login requerido');
  const { db } = deps;
  const ahora = (deps.now || Date.now)();
  const leer = async (/** @type {string} */ ruta) => (await db.doc(ruta).get()).data() || {};
  const [flags, configDoc, rol] = await Promise.all([
    leer('app_config/feature_flags'),
    leer('app_config/plan_demanda_config'),
    deps.getUserRole(auth.uid),
  ]);
  const acceso = accesoPlanDemanda({ flags, rol: rol?.role, vendedor: rol?.vendor });
  if (!acceso.entra) throw mkErr('permission-denied', 'sección no habilitada para este usuario');
  const cfg = normalizarConfigPlan(configDoc);
  const hoy = hoyArgentina(ahora);
  const meses = mesesHorizonte(hoy, cfg.horizonteMeses);
  const propia = normalizarVendorKey(rol?.vendor);
  const accion = data?.accion;

  if (accion === 'mio') return verPlan();
  if (accion === 'totales') return verTotales();
  if (!['agregar', 'quitar', 'guardarCelda'].includes(accion))
    throw mkErr('invalid-argument', 'acción desconocida');
  if (!acceso.carga) throw mkErr('permission-denied', 'solo lectura');
  if (cfg.pausado) throw mkErr('permission-denied', 'La carga está en pausa');
  const itemCode = codigoArticulo(data?.itemCode);
  const ref = db.collection(PLAN).doc(`${propia}__${itemCode}`);
  const fila = (/** @type {object} */ x) => ({
    vendorKey: propia,
    itemCode,
    at: ahora,
    uid: auth.uid,
    rol: String(rol?.role || ''),
    origen: 'vendedor',
    ...x,
  });

  if (accion === 'agregar') {
    const ficha = await buscarEnCatalogo(itemCode);
    if (!ficha) throw mkErr('not-found', 'Ese artículo no está en el catálogo');
    const desc = String(ficha.desc ?? '');
    const guardado = await db.runTransaction(async (/** @type {any} */ tx) => {
      const actual = await tx.get(ref);
      const previo = actual.exists ? actual.data() : null;
      if (previo && previo.vendorKey !== propia)
        throw mkErr('not-found', 'ese artículo no está en tu plan');
      const doc = previo
        ? { ...previo, desc, activo: true, actualizadoAt: ahora, actualizadoPor: auth.uid }
        : {
            vendorKey: propia,
            uid: auth.uid,
            itemCode,
            desc,
            meses: {},
            activo: true,
            creadoAt: ahora,
            creadoPor: auth.uid,
            actualizadoAt: ahora,
            actualizadoPor: auth.uid,
          };
      tx.set(ref, doc);
      tx.set(
        db.collection(CAMBIOS).doc(),
        fila({ mes: null, antes: null, despues: null, tipo: 'agregar' })
      );
      return doc;
    });
    const [refDoc, stock] = await Promise.all([
      leer(`${REFERENCIA}/${propia}__${itemCode}`),
      leer(`${REFERENCIA}/_stock`),
    ]);
    return articulo(guardado, refDoc, stock);
  }

  if (accion === 'quitar') {
    await db.runTransaction(async (/** @type {any} */ tx) => {
      const actual = await tx.get(ref);
      if (!esMio(actual)) throw mkErr('not-found', 'ese artículo no está en tu plan');
      tx.update(ref, { activo: false, actualizadoAt: ahora, actualizadoPor: auth.uid });
      tx.set(
        db.collection(CAMBIOS).doc(),
        fila({ mes: null, antes: null, despues: null, tipo: 'quitar' })
      );
    });
    return { ok: true };
  }

  // guardarCelda
  const mes = String(data?.mes ?? '');
  if (!meses.includes(mes)) throw mkErr('invalid-argument', 'mes fuera del plan');
  const cantidad = data?.cantidad;
  if (
    typeof cantidad !== 'number' ||
    !Number.isInteger(cantidad) ||
    cantidad < 0 ||
    cantidad > TOPE
  )
    throw mkErr('invalid-argument', 'cantidad inválida');
  return db.runTransaction(async (/** @type {any} */ tx) => {
    const actual = await tx.get(ref);
    if (!esMio(actual)) throw mkErr('not-found', 'ese artículo no está en tu plan');
    const previo = actual.data();
    const antes = Number(previo.meses?.[mes]) || 0;
    if (antes === cantidad) return { ok: true, sinCambios: true };
    const nuevos = { ...(previo.meses || {}) };
    if (cantidad === 0) delete nuevos[mes];
    else nuevos[mes] = cantidad;
    tx.update(ref, { meses: nuevos, actualizadoAt: ahora, actualizadoPor: auth.uid });
    tx.set(db.collection(CAMBIOS).doc(), fila({ mes, antes, despues: cantidad, tipo: 'celda' }));
    return { ok: true, actualizadoAt: ahora };
  });

  /** Existe, está activo y es de quien pide (no solo por el id). @param {any} d */
  function esMio(d) {
    return d.exists && d.data().activo === true && d.data().vendorKey === propia;
  }

  async function verPlan() {
    /** @type {string[] | undefined} */
    let vendedores;
    let clave = propia;
    /** @type {Record<string, number> | undefined} */
    let cargados;
    if (acceso.veTodo) {
      // Todos los que pueden cargar (aunque todavía no hayan cargado nada) y
      // cuántos artículos tiene cada uno, para que compras vea quién falta.
      const [activos, roles] = await Promise.all([
        db.collection(PLAN).where('activo', '==', true).get(),
        db.collection('roles').get(),
      ]);
      /** @type {Record<string, number>} */
      const conteo = {};
      for (const d of roles.docs) {
        const r = d.data() || {};
        if (!accesoPlanDemanda({ flags, rol: r.role, vendedor: r.vendor }).carga) continue;
        const vk = normalizarVendorKey(r.vendor);
        if (vk) conteo[vk] = 0;
      }
      for (const d of activos.docs) {
        const vk = d.data().vendorKey;
        if (vk) conteo[vk] = (conteo[vk] || 0) + 1;
      }
      cargados = conteo;
      vendedores = Object.keys(conteo).sort();
      const primeroConCarga = vendedores.find((v) => conteo[v] > 0);
      clave = normalizarVendorKey(data?.vendorKey) || primeroConCarga || vendedores[0] || '';
    }
    const docs = clave
      ? (
          await db
            .collection(PLAN)
            .where('vendorKey', '==', clave)
            .where('activo', '==', true)
            .get()
        ).docs.map((/** @type {any} */ d) => d.data())
      : [];
    const [refs, stock] = await Promise.all([
      Promise.all(
        docs.map((/** @type {any} */ d) => leer(`${REFERENCIA}/${clave}__${d.itemCode}`))
      ),
      leer(`${REFERENCIA}/_stock`),
    ]);
    const articulos = docs
      .map((/** @type {any} */ d, /** @type {number} */ i) => articulo(d, refs[i], stock))
      .sort((/** @type {any} */ a, /** @type {any} */ b) => a.desc.localeCompare(b.desc, 'es'));
    return {
      hoy,
      meses,
      puedeEditar: acceso.carga,
      vendorKey: clave,
      ...(vendedores ? { vendedores, cargados } : {}),
      articulos,
      referenciaAl: typeof stock.calculadoAt === 'number' ? stock.calculadoAt : null,
    };
  }

  /** Lo que piden todos los vendedores por artículo, para Forecast. Solo compras. */
  async function verTotales() {
    if (!acceso.veTodo) throw mkErr('permission-denied', 'solo para compras');
    const n = data?.meses;
    if (!Number.isInteger(n) || n < 1 || n > 24)
      throw mkErr('invalid-argument', 'cantidad de meses inválida');
    const proximos = mesesHorizonte(hoy, n);
    /** @type {Record<string, number>} */
    const porSku = {};
    /** @type {Record<string, Record<string, number>>} */
    const porMes = {};
    const docs = (await db.collection(PLAN).where('activo', '==', true).get()).docs;
    for (const d of docs) {
      const { itemCode, meses: cargado } = d.data();
      for (const m of proximos) {
        const u = Number(cargado?.[m]) || 0;
        if (u <= 0) continue;
        porSku[itemCode] = (porSku[itemCode] || 0) + u;
        porMes[itemCode] ??= {};
        porMes[itemCode][m] = (porMes[itemCode][m] || 0) + u;
      }
    }
    return { meses: proximos, porSku, porMes };
  }

  /** @param {any} d @param {any} refDoc @param {any} stock */
  function articulo(d, refDoc, stock) {
    const libre = stock?.porSku?.[d.itemCode];
    return {
      itemCode: d.itemCode,
      desc: String(d.desc ?? ''),
      meses: d.meses || {},
      referencia: refDoc?.porMes || {},
      stockLibre: typeof libre === 'number' ? libre : null,
      actualizadoAt: typeof d.actualizadoAt === 'number' ? d.actualizadoAt : null,
    };
  }

  /** @param {string} code */
  async function buscarEnCatalogo(code) {
    const trozos = await db.collection('product_catalog').get();
    for (const t of trozos.docs)
      for (const it of t.data()?.items || [])
        if (
          String(it.code ?? '')
            .trim()
            .toUpperCase() === code
        )
          return it;
    return null;
  }
}
