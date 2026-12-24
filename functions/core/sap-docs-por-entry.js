// @ts-check
/**
 * Pide a SAP solo los documentos indicados, de a 20 por consulta (el máximo
 * que Service Layer entrega por página). Reemplaza a recorrer los últimos
 * 2.000 documentos para usar unas decenas.
 */
import { sapGet } from './sap-sl-client.js';

const POR_CONSULTA = 20;

/**
 * Los que SAP no devuelve faltan en el resultado. Un error corta todo: una
 * lectura a medias no se distingue de un documento que no existe.
 * @param {import('./sap-sl-client.js').SapSession} session
 * @param {import('./sap-sl-client.js').SapSlDeps} deps
 * @param {'Invoices' | 'Orders' | 'Quotations'} entidad
 * @param {string} campos Tiene que incluir DocEntry.
 * @param {Iterable<any>} docEntries
 * @returns {Promise<Map<number, any>>}
 */
export async function docsPorDocEntry(session, deps, entidad, campos, docEntries) {
  const pedidos = [...new Set([...docEntries].map(Number))].filter((n) => n > 0);
  /** @type {Map<number, any>} */
  const out = new Map();
  for (let i = 0; i < pedidos.length; i += POR_CONSULTA) {
    const lote = new Set(pedidos.slice(i, i + POR_CONSULTA));
    const filtro = [...lote].map((n) => `DocEntry eq ${n}`).join(' or ');
    const r = await sapGet(
      session,
      `/b1s/v1/${entidad}?$filter=${encodeURIComponent(filtro)}` +
        `&$select=${encodeURIComponent(campos)}`,
      deps
    );
    if (r.status !== 200 || !Array.isArray(r.body?.value)) {
      throw new Error(`${entidad} por DocEntry status=${r.status}`);
    }
    for (const d of r.body.value) {
      if (lote.has(Number(d.DocEntry))) out.set(Number(d.DocEntry), d);
    }
  }
  return out;
}
