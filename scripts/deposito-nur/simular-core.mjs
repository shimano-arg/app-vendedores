// @ts-check
/**
 * Simulación de la columna Depósito con las mismas reglas que usa la app.
 * No se conecta a nada: recibe datos y devuelve números.
 */
import { resumenPedido } from '../../functions/core/deposito-nur-estado-core.js';
import {
  filasDesdeGrilla,
  juntarFilas,
  ubicarColumnas,
} from '../../functions/core/deposito-nur-planilla-core.js';
import { computeColumn } from '../../functions/core/planner-compute-column.js';

const DIA = 86400000;

/**
 * @param {Object} datos
 * @param {{seguimiento: unknown[][], entregas: unknown[][]}} datos.hojas
 * @param {Array<Record<string, any>>} datos.pedidos
 * @param {Array<{remito: string, factura: string | number}>} datos.remitosSap
 * @param {number} datos.ahora
 */
export function simular({ hojas, pedidos, remitosSap, ahora }) {
  /** @param {'seguimiento' | 'entregas'} hoja */
  const leer = (hoja) => {
    const u = ubicarColumnas(hoja, hojas[hoja].slice(0, hoja === 'entregas' ? 5 : 2));
    if (!u.ok) throw new Error(`Faltan columnas en ${hoja}: ${u.faltan.join(', ')}`);
    return filasDesdeGrilla(u, hojas[hoja]);
  };
  const { remitos, avisos } = juntarFilas(leer('seguimiento'), leer('entregas'));

  /** @type {Map<number, any[]>} */
  const porFactura = new Map();
  const conFactura = new Set();
  for (const { remito, factura } of remitosSap) {
    const r = remitos.get(String(Number(remito)));
    if (!r || r.categoria === 'B') continue;
    conFactura.add(r.remito);
    porFactura.set(Number(factura), [...(porFactura.get(Number(factura)) || []), r]);
  }

  /** @type {Record<string, {pedidos: number, importe: number}>} */
  const antes = {};
  /** @type {typeof antes} */
  const despues = {};
  /** @type {Record<string, {pedidos: number, importe: number}>} */
  const pasan = {};
  /** @param {typeof antes} donde @param {string} col @param {number} importe */
  const sumar = (donde, col, importe) => {
    donde[col] = donde[col] || { pedidos: 0, importe: 0 };
    donde[col].pedidos += 1;
    donde[col].importe += importe;
  };
  const enlazados = new Set();
  let masDe30Dias = 0;
  for (const p of pedidos) {
    const suyos = new Set(
      (p.sapLinkage?.appliedInvoiceDocEntries || []).flatMap(
        (/** @type {unknown} */ f) => porFactura.get(Number(f)) || []
      )
    );
    for (const r of suyos) enlazados.add(r.remito);
    const depositoNur = resumenPedido([...suyos]);
    const col0 = computeColumn(p);
    const col1 = computeColumn({ ...p, depositoNur }, { deposito: true });
    const importe = Number(p.invoicedAmount) || 0;
    sumar(antes, col0, importe);
    sumar(despues, col1, importe);
    if (col0 !== col1) sumar(pasan, `${col0} → ${col1}`, importe);
    if (col1 === 'deposito') {
      const llegadas = depositoNur
        .filter((r) => r.pendiente && r.recibidoEl)
        .map((r) => Date.parse(String(r.recibidoEl)));
      if (llegadas.length && ahora - Math.min(...llegadas) > 30 * DIA) masDe30Dias += 1;
    }
  }

  const buscados = [...remitos.values()].filter((r) => r.categoria !== 'B');
  /** @type {Record<string, number>} */
  const problemas = {};
  for (const a of avisos) {
    const k = a.valor ? `${a.motivo}: ${a.valor}` : a.motivo;
    problemas[k] = (problemas[k] || 0) + 1;
  }
  return {
    remitos: remitos.size,
    remitosBike: remitos.size - buscados.length,
    remitosSinFactura: buscados.filter((r) => !conFactura.has(r.remito)).length,
    remitosSinPedido: buscados.filter((r) => conFactura.has(r.remito) && !enlazados.has(r.remito))
      .length,
    antes,
    despues,
    pasan,
    masDe30Dias,
    problemas,
    totalCoincide:
      Object.values(antes).reduce((n, c) => n + c.pedidos, 0) ===
      Object.values(despues).reduce((n, c) => n + c.pedidos, 0),
  };
}
