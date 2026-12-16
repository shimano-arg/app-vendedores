// @ts-check
/**
 * Lecturas de pedidos abiertos. Son unos cientos y cada lectura se paga: acá
 * viven las formas de pedir menos.
 */

/**
 * Pedidos abiertos que ya tienen oferta en SAP. Usa el índice
 * closedAt + transferidoSAP.docEntry; si todavía no existe, lee todos los
 * abiertos: quien llama filtra igual.
 * @param {{fbDb: any, log?: (msg: string, extra?: Record<string, unknown>) => void}} deps
 * @returns {Promise<any>} QuerySnapshot
 */
export async function pedidosAbiertosConOferta(deps) {
  const abiertos = deps.fbDb.collection('pedidos').where('closedAt', '==', null);
  try {
    return await abiertos.where('transferidoSAP.docEntry', '>', 0).get();
  } catch (e) {
    const err = /** @type {any} */ (e);
    if (err?.code !== 9 && err?.code !== 'failed-precondition') throw e;
    (deps.log || (() => {}))('[pedidos-abiertos] falta el índice; leo todos');
    return abiertos.get();
  }
}

/**
 * Lee los pedidos abiertos la primera vez que se piden y reutiliza el
 * resultado. Para pasos seguidos de una misma corrida, no entre corridas.
 * @param {any} fbDb
 * @returns {() => Promise<any[]>} QueryDocumentSnapshot[]
 */
export function unaSolaLectura(fbDb) {
  /** @type {Promise<any[]> | null} */
  let lectura = null;
  return () => {
    lectura ??= leer(fbDb).catch((e) => {
      lectura = null;
      throw e;
    });
    return lectura;
  };
}

/** @param {any} fbDb */
async function leer(fbDb) {
  const snap = await fbDb.collection('pedidos').where('closedAt', '==', null).get();
  /** @type {any[]} */
  const docs = [];
  snap.forEach((/** @type {any} */ d) => docs.push(d));
  return docs;
}
