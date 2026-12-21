// @ts-check
/**
 * Plan de demanda: plazos de llegada por artículo. Solo compras (admin y
 * gerente). Lo llama consultarPlanDemanda, que ya revisó login e interruptor.
 */

const ARTICULOS = 'plan_demanda_articulos';
const PLAN = 'plan_demanda';
const CAMBIOS = 'plan_demanda_cambios';
const POR_TRANSACCION = 200; // 2 escrituras por artículo, debajo del tope de 500

/** @param {string} code @param {string} message */
function mkErr(code, message) {
  return Object.assign(new Error(message), { code });
}

/** @param {unknown} v @returns {number|null} */
function plazoValido(v) {
  if (v === null) return null;
  if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 24) return v;
  throw mkErr('invalid-argument', 'plazo inválido');
}

/**
 * @param {{ db: any, ahora: number, uid: string, rol: string, pausado: boolean,
 *   catalogo: () => Promise<{ code: string, desc: string, fam: string }[]>,
 *   codigo: (v: unknown) => string }} ctx
 * @param {any} data
 */
export async function accionPlazos(ctx, data) {
  const { db, ahora, uid } = ctx;
  const accion = data?.accion;
  const fila = (
    /** @type {string} */ itemCode,
    /** @type {number|null} */ antes,
    /** @type {number|null} */ despues
  ) => ({
    vendorKey: null,
    itemCode,
    mes: null,
    antes,
    despues,
    at: ahora,
    uid,
    rol: ctx.rol,
    origen: 'compras',
    tipo: 'plazo',
  });
  const cambio = (/** @type {number|null} */ plazoMeses) => ({
    plazoMeses,
    plazoActualizadoAt: ahora,
    plazoActualizadoPor: uid,
  });

  if (accion === 'plazos') {
    const [cat, articulos, activos] = await Promise.all([
      ctx.catalogo(),
      db.collection(ARTICULOS).get(),
      db.collection(PLAN).where('activo', '==', true).get(),
    ]);
    /** @type {Map<string, Set<string>>} */
    const planes = new Map();
    for (const d of activos.docs) {
      const x = d.data();
      if (!planes.has(x.itemCode)) planes.set(x.itemCode, new Set());
      planes.get(x.itemCode)?.add(x.vendorKey);
    }
    /** @type {Map<string, any>} */
    const datos = new Map(articulos.docs.map((/** @type {any} */ d) => [d.id, d.data()]));
    /** @type {Map<string, number>} */
    const familias = new Map();
    for (const it of cat) if (it.fam) familias.set(it.fam, (familias.get(it.fam) || 0) + 1);
    const lista = cat
      .filter((it) => planes.has(it.code) || Number.isInteger(datos.get(it.code)?.plazoMeses))
      .map((it) => {
        const d = datos.get(it.code) || {};
        return {
          itemCode: it.code,
          desc: it.desc,
          fam: it.fam,
          plazoMeses: Number.isInteger(d.plazoMeses) ? d.plazoMeses : null,
          plazoSugerido: Number.isInteger(d.plazoSugerido) ? d.plazoSugerido : null,
          enPlanes: planes.get(it.code)?.size || 0,
        };
      })
      .sort((a, b) => a.desc.localeCompare(b.desc, 'es'));
    return {
      familias: [...familias]
        .map(([fam, n]) => ({ fam, n }))
        .sort((a, b) => a.fam.localeCompare(b.fam, 'es')),
      articulos: lista,
    };
  }

  if (ctx.pausado) throw mkErr('permission-denied', 'La carga está en pausa');
  const plazoMeses = plazoValido(data?.plazoMeses);

  if (accion === 'guardarPlazo') {
    const itemCode = ctx.codigo(data?.itemCode);
    if (!(await ctx.catalogo()).some((it) => it.code === itemCode))
      throw mkErr('not-found', 'Ese artículo no está en el catálogo');
    const ref = db.collection(ARTICULOS).doc(itemCode);
    return db.runTransaction(async (/** @type {any} */ tx) => {
      const actual = await tx.get(ref);
      const antes = Number.isInteger(actual.data()?.plazoMeses) ? actual.data().plazoMeses : null;
      if (antes === plazoMeses) return { ok: true, sinCambios: true };
      tx.set(ref, { ...(actual.data() || {}), itemCode, ...cambio(plazoMeses) });
      tx.set(db.collection(CAMBIOS).doc(), fila(itemCode, antes, plazoMeses));
      return { ok: true, actualizadoAt: ahora };
    });
  }

  // plazoFamilia
  const fam = String(data?.fam ?? '').trim();
  const codigos = (await ctx.catalogo()).filter((it) => fam && it.fam === fam).map((it) => it.code);
  if (!codigos.length) throw mkErr('not-found', 'No hay artículos de esa familia');
  let cambiados = 0;
  for (let i = 0; i < codigos.length; i += POR_TRANSACCION) {
    const tramo = codigos.slice(i, i + POR_TRANSACCION);
    cambiados += await db.runTransaction(async (/** @type {any} */ tx) => {
      const refs = tramo.map((c) => db.collection(ARTICULOS).doc(c));
      const actuales = await Promise.all(refs.map((r) => tx.get(r)));
      let n = 0;
      actuales.forEach((/** @type {any} */ a, /** @type {number} */ k) => {
        const antes = Number.isInteger(a.data()?.plazoMeses) ? a.data().plazoMeses : null;
        if (antes === plazoMeses) return;
        tx.set(refs[k], { ...(a.data() || {}), itemCode: tramo[k], ...cambio(plazoMeses) });
        tx.set(db.collection(CAMBIOS).doc(), fila(tramo[k], antes, plazoMeses));
        n++;
      });
      return n;
    });
  }
  return { ok: true, cambiados };
}
