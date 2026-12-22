// @ts-check
/**
 * Pedidos recomendados: cuánto de lo enviado a la lista de espera se facturó.
 *
 * Cuenta las unidades de esos artículos, facturadas a ese cliente en los 30
 * días siguientes al envío y hasta la cantidad enviada. Las notas de crédito
 * restan. Una misma factura no se cuenta dos veces. Lo que se borró de la
 * espera sin confirmar no suma. Puro, sin Firestore.
 */
import { diasEntre } from './recomendados-core.js';

export const DIAS_PARA_FACTURAR = 30;

/**
 * @typedef {{ recId: string, cardCode: string, fecha: string, lineas: { sku: string, cantidad: number, importe: number }[] }} Envio
 * @typedef {{ fecha: string, uds: number, ars: number }} Factura
 */

/**
 * Facturas por cliente y artículo, con las notas de crédito ya descontadas de
 * la factura anterior más cercana.
 * @param {any[]} clientes `clientes` de Pedidos del mes, de uno o más meses
 * @returns {Map<string, Factura[]>}
 */
export function facturasNetas(clientes) {
  /** @type {Map<string, Factura[]>} */
  const porClave = new Map();
  for (const c of clientes) {
    for (const s of c.skus) {
      const k = `${c.cardCode}|${s.sku.trim().toUpperCase()}`;
      porClave.set(k, [
        ...(porClave.get(k) || []),
        ...s.facturas.map((/** @type {any} */ f) => ({ fecha: f.fecha, uds: f.uds, ars: f.ars })),
      ]);
    }
  }
  for (const [k, filas] of porClave) {
    const orden = filas.sort((a, b) => a.fecha.localeCompare(b.fecha) || b.uds - a.uds);
    const ventas = orden.filter((f) => f.uds > 0);
    for (const nc of orden.filter((f) => f.uds < 0)) {
      let resta = -nc.uds;
      for (const v of ventas.filter((x) => x.fecha <= nc.fecha).reverse()) {
        const n = Math.min(resta, v.uds);
        v.ars -= v.uds > 0 ? (v.ars * n) / v.uds : 0;
        v.uds -= n;
        resta -= n;
      }
    }
    porClave.set(k, ventas);
  }
  return porClave;
}

/**
 * @param {{ envios: Envio[], clientes: any[], mes: string, confirmados: Set<string> }} x
 *   `mes` como AAAA-MM; `confirmados`, los `recId` que tienen un pedido
 * @returns {{ enviados: number, montoEnviado: number, pedidosFacturados: number, facturado: number }}
 *   lo enviado en el mes y lo facturado en el mes, aunque se haya enviado antes
 */
export function medirRecomendados({ envios, clientes, mes, confirmados }) {
  const facturas = facturasNetas(clientes);
  const out = { enviados: 0, montoEnviado: 0, pedidosFacturados: 0, facturado: 0 };
  for (const e of [...envios].sort((a, b) => a.fecha.localeCompare(b.fecha))) {
    if (e.fecha.startsWith(mes)) {
      out.enviados++;
      out.montoEnviado += e.lineas.reduce((s, l) => s + l.importe, 0);
    }
    if (!confirmados.has(e.recId)) continue;
    let delMes = 0;
    for (const l of e.lineas) {
      let falta = l.cantidad;
      for (const f of facturas.get(`${e.cardCode}|${l.sku.trim().toUpperCase()}`) || []) {
        const dias = diasEntre(e.fecha, f.fecha);
        if (falta <= 0 || f.uds <= 0 || dias < 0 || dias > DIAS_PARA_FACTURAR) continue;
        const n = Math.min(falta, f.uds);
        const ars = (f.ars * n) / f.uds;
        f.uds -= n;
        f.ars -= ars;
        falta -= n;
        if (f.fecha.startsWith(mes)) delMes += ars;
      }
    }
    if (delMes > 0) out.pedidosFacturados++;
    out.facturado += delMes;
  }
  return {
    ...out,
    montoEnviado: Math.round(out.montoEnviado),
    facturado: Math.round(out.facturado),
  };
}
