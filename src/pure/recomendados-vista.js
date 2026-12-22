// @ts-check
/** Pedidos recomendados: filtros y textos de la pantalla. Sin DOM ni Firebase. */
import { fmtArs } from './pedidos-del-mes-view.js';

const normal = (/** @type {unknown} */ s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

/**
 * @param {any[]} pedidos
 * @param {string} q
 * @param {string} vendedor
 */
export function filtrarPedidos(pedidos, q, vendedor) {
  const partes = normal(q).split(/\s+/).filter(Boolean);
  return pedidos.filter((p) => {
    if (vendedor && p.vendedor !== vendedor) return false;
    const texto = normal([p.nombre, p.razonSocial, p.cardCode, p.localidad].join(' '));
    return partes.every((x) => texto.includes(x));
  });
}

/** "hoy a las 5:00", "ayer a las 5:00", "el 15/12 a las 5:00", en hora argentina. */
export function textoArmado(/** @type {string} */ iso, /** @type {number} */ ahora) {
  if (!iso) return '';
  const zona = { timeZone: 'America/Argentina/Buenos_Aires' };
  const dia = (/** @type {number} */ ms) =>
    new Intl.DateTimeFormat('en-CA', zona).format(new Date(ms));
  const ms = Date.parse(iso);
  const hora = new Intl.DateTimeFormat('es-AR', {
    ...zona,
    hour: 'numeric',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ms));
  const [, m, d] = dia(ms).split('-');
  const cuando =
    dia(ms) === dia(ahora) ? 'hoy' : dia(ms) === dia(ahora - 86400000) ? 'ayer' : `el ${d}/${m}`;
  return `${cuando} a las ${hora.replace(/^0/, '')}`;
}

/**
 * Lo que falta facturar este mes, o '' si no hay objetivo cargado.
 * @param {number|null} objetivo
 * @param {number} facturado
 */
export function textoObjetivo(objetivo, facturado) {
  if (!objetivo || !Number.isFinite(facturado)) return '';
  const falta = objetivo - facturado;
  return falta > 0
    ? `Te faltan ${fmtArs(falta)} para tu objetivo del mes`
    : 'Ya llegaste a tu objetivo del mes';
}

/**
 * Por qué un cliente no tiene ese pedido. Las ventas cargadas empiezan en julio de 2026.
 * @param {'historial'|'zona'} tipo
 * @param {boolean} clienteNuevo
 */
export function motivoSinPedido(tipo, clienteNuevo) {
  if (tipo === 'zona') return 'Nada nuevo en la zona';
  return clienteNuevo ? 'Sin compras desde julio' : 'Nada para reponer hoy';
}

/** Aviso de pedido chico, o ''. */
export function textoAviso(/** @type {any} */ p) {
  if (p.bajoElMinimo && p.bajoPorStock) {
    return `Quedó menos stock que a la mañana: el pedido bajó a ${fmtArs(p.total)}.`;
  }
  if (p.bajoElMinimo) {
    return `Es un pedido chico: no llega a ${fmtArs(p.minimoArs)}. Podés enviarlo igual.`;
  }
  return p.lineas.length < p.minimoArticulos
    ? `Es un pedido chico: tiene menos de ${p.minimoArticulos} artículos. Podés enviarlo igual.`
    : '';
}

/** Lo enviado a la lista de espera y lo facturado este mes. */
export function textoResumen(/** @type {any} */ r) {
  const n = (/** @type {number} */ x) => (x === 1 ? '1 pedido' : `${x} pedidos`);
  const parte = r.totalDelMes > 0 ? (r.facturado / r.totalDelMes) * 100 : 0;
  const pct = parte.toLocaleString('es-AR', { maximumFractionDigits: 1 });
  return {
    enviados: r.enviados ? `${n(r.enviados)} por ${fmtArs(r.montoEnviado)}` : 'Ninguno todavía',
    facturado: r.facturado
      ? `${fmtArs(r.facturado)} de ${n(r.pedidosFacturados)} (${pct}% de lo facturado)`
      : 'Nada todavía',
  };
}
