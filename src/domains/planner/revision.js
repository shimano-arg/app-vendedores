// @ts-check
/**
 * Ofertas para revisar (Planner → Config): cerradas en SAP sin una orden
 * vigente que se pueda vincular sola. La lista la arma
 * syncSapQuotationClosuresToApp y trae solo identificadores; los datos salen
 * de los pedidos que este usuario ya tiene cargados.
 */

const MOTIVOS = {
  sin_orden: 'Cerrada en SAP y sin orden vigente',
  varias_ordenes: 'Tiene más de una orden en SAP',
};

/**
 * @param {Array<{pedidoId: string, sqDocNum?: number | null, motivo: string}>} items
 * @param {(id: string) => any} buscar
 */
export function filasRevision(items, buscar) {
  return items
    .map((x) => {
      const p = buscar(x.pedidoId);
      // Se destrabó o se cerró después de armada la lista.
      if (p?.transferidoSAP?.orderDocEntry || p?.closedAt) return null;
      const vendedor = p?.vendorAssigned || p?.assignedVendorKey || p?.ownerVendor;
      return {
        id: x.pedidoId,
        cliente: p?.clientName || 'Pedido de hace más de 90 días',
        detalle: [
          vendedor || (p && 'Sin vendedor'),
          p?.orderNumber && `ORDEN ${p.orderNumber}`,
          x.sqDocNum && `Oferta SAP ${x.sqDocNum}`,
        ]
          .filter(Boolean)
          .join(' · '),
        motivo: /** @type {Record<string, string>} */ (MOTIVOS)[x.motivo] || 'Revisar en SAP',
        abrible: !!p,
      };
    })
    .filter((x) => x !== null)
    .sort((a, b) => a.detalle.localeCompare(b.detalle, 'es'));
}

/** @param {string} etiqueta @param {string} texto @param {string} estilo */
function nodo(etiqueta, texto, estilo) {
  const e = document.createElement(etiqueta);
  e.textContent = texto;
  e.style.cssText = estilo;
  return e;
}

export async function renderPlannerRevision() {
  const caja = document.getElementById('planner-revision-root');
  const w = /** @type {any} */ (window);
  if (!caja) return;
  caja.replaceChildren();
  if (!['admin', 'gerente', 'interno'].includes(w.userRole)) return;
  const titulo = nodo(
    'h3',
    'Ofertas para revisar',
    'margin:0 0 4px;font-weight:700;font-size:22px'
  );
  const aviso = nodo('p', 'Cargando…', 'font-size:13px;opacity:.65;margin:0 0 14px');
  caja.append(titulo, aviso);
  try {
    const doc = await w.fbDb.doc('app_config/planner_ofertas_revision').get();
    const items = doc.data()?.items;
    const filas = filasRevision(Array.isArray(items) ? items : [], (id) =>
      w.plannerPedidosCache?.get(id)
    );
    titulo.textContent = `Ofertas para revisar (${filas.length})`;
    aviso.textContent = filas.length
      ? 'La app no las mueve sola. Revisalas en SAP. La lista se actualiza cada 15 minutos.'
      : 'No hay ofertas trabadas.';
    for (const f of filas) {
      const b = document.createElement('button');
      b.type = 'button';
      b.disabled = !f.abrible;
      b.style.cssText =
        'display:block;width:100%;text-align:left;margin:0 0 8px;padding:12px 14px;border:1px solid rgba(0,0,0,.08);border-radius:12px;background:var(--bg-elevated,#fff);color:inherit;font:inherit;cursor:pointer';
      b.append(
        nodo('div', f.cliente, 'font-weight:600;font-size:14px'),
        nodo('div', f.detalle, 'font-size:13px;opacity:.7;margin-top:2px'),
        nodo('div', f.motivo, 'font-size:13px;color:#b45309;margin-top:2px')
      );
      b.addEventListener('click', () => w.openPlannerCardModal(f.id));
      caja.append(b);
    }
  } catch (e) {
    console.warn('[planner] ofertas para revisar', e);
    aviso.textContent = 'No se pudo cargar la lista. Volvé a abrir Config para reintentar.';
  }
}
/** @type {any} */ (window).renderPlannerRevision = renderPlannerRevision;
