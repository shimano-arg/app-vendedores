// @ts-check
/**
 * Plan de demanda: lo que responde planDemandaCF.
 *
 * El navegador no lee ni escribe las colecciones del módulo: todo pasa por acá.
 * La clave del vendedor sale siempre de roles/{uid}, nunca de lo que manda la app.
 */
import { accesoPlanDemanda, normalizarConfigPlan } from './plan-demanda-acceso.js';
import { mesesHorizonte, normalizarVendorKey } from './plan-demanda-core.js';
import { accionPlazos } from './plan-demanda-plazos-core.js';
import { hoyArgentina } from './recomendados-datos.js';

const PLAN = 'plan_demanda';
const CAMBIOS = 'plan_demanda_cambios';
const REFERENCIA = 'plan_demanda_referencia';
const ARTICULOS = 'plan_demanda_articulos';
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
  /** @type {Promise<{ code: string, desc: string, fam: string }[]> | null} */
  let catalogoLeido = null;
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
  if (['plazos', 'guardarPlazo', 'plazoFamilia'].includes(accion)) {
    if (!acceso.compras) throw mkErr('permission-denied', 'solo compras');
    return accionPlazos(
      {
        db,
        ahora,
        uid: auth.uid,
        rol: String(rol?.role || ''),
        pausado: cfg.pausado,
        catalogo: leerCatalogo,
        codigo: codigoArticulo,
      },
      data
    );
  }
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
    const [refDoc, stock, fichaArt] = await Promise.all([
      leer(`${REFERENCIA}/${propia}__${itemCode}`),
      leer(`${REFERENCIA}/_stock`),
      leer(`${ARTICULOS}/${itemCode}`),
    ]);
    return articulo(guardado, refDoc, stock, fichaArt);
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
    if (acceso.veTodo) {
      const activos = await db.collection(PLAN).where('activo', '==', true).get();
      vendedores = [...new Set(activos.docs.map((/** @type {any} */ d) => d.data().vendorKey))]
        .filter(Boolean)
        .sort();
      clave = normalizarVendorKey(data?.vendorKey) || vendedores[0] || '';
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
    const [refs, fichas, stock] = await Promise.all([
      Promise.all(
        docs.map((/** @type {any} */ d) => leer(`${REFERENCIA}/${clave}__${d.itemCode}`))
      ),
      Promise.all(docs.map((/** @type {any} */ d) => leer(`${ARTICULOS}/${d.itemCode}`))),
      leer(`${REFERENCIA}/_stock`),
    ]);
    const articulos = docs
      .map((/** @type {any} */ d, /** @type {number} */ i) =>
        articulo(d, refs[i], stock, fichas[i])
      )
      .sort((/** @type {any} */ a, /** @type {any} */ b) => a.desc.localeCompare(b.desc, 'es'));
    return {
      hoy,
      meses,
      puedeEditar: acceso.carga,
      vendorKey: clave,
      ...(vendedores ? { vendedores } : {}),
      articulos,
      referenciaAl: typeof stock.calculadoAt === 'number' ? stock.calculadoAt : null,
    };
  }

  /** @param {any} d @param {any} refDoc @param {any} stock @param {any} [ficha] */
  function articulo(d, refDoc, stock, ficha) {
    const libre = stock?.porSku?.[d.itemCode];
    const plazo = ficha?.plazoMeses;
    return {
      itemCode: d.itemCode,
      desc: String(d.desc ?? ''),
      meses: d.meses || {},
      referencia: refDoc?.porMes || {},
      stockLibre: typeof libre === 'number' ? libre : null,
      actualizadoAt: typeof d.actualizadoAt === 'number' ? d.actualizadoAt : null,
      plazoMeses: Number.isInteger(plazo) ? plazo : null,
    };
  }

  /** El catálogo de la app (trozos de product_catalog), leído una vez por llamada. */
  function leerCatalogo() {
    catalogoLeido ||= db
      .collection('product_catalog')
      .get()
      .then((/** @type {any} */ trozos) => {
        const out = [];
        for (const t of trozos.docs)
          for (const it of t.data()?.items || []) {
            const code = String(it.code ?? '')
              .trim()
              .toUpperCase();
            if (code) out.push({ code, desc: String(it.desc ?? ''), fam: String(it.fam ?? '') });
          }
        return out;
      });
    return /** @type {Promise<{ code: string, desc: string, fam: string }[]>} */ (catalogoLeido);
  }

  /** @param {string} code */
  async function buscarEnCatalogo(code) {
    return (await leerCatalogo()).find((it) => it.code === code) || null;
  }
}
