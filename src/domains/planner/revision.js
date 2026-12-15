// @ts-check
/**
 * Ofertas para revisar (Planner → Config). Junta dos listas que arma el
 * servidor: ofertas cerradas en SAP sin una orden que se pueda vincular sola,
 * y órdenes cargadas sin partir de la oferta que se parecen a un pedido. Traen
 * solo identificadores; los datos salen de los pedidos que este usuario ya
 * tiene cargados.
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

/**
 * Posibles órdenes. Sin el pedido cargado no hay con qué decidir: se omite.
 * @param {any[]} items
 * @param {(id: string) => any} buscar
 */
export function filasSugeridas(items, buscar) {
  return items
    .map((x) => {
      const p = buscar(x.pedidoId);
      if (!p || p.transferidoSAP?.orderDocEntry || p.closedAt) return null;
      const vendedor = p.vendorAssigned || p.assignedVendorKey || p.ownerVendor;
      return {
        id: x.pedidoId,
        orderDocEntry: x.orderDocEntry,
        cliente: p.clientName || 'Sin nombre',
        detalle: [
          vendedor || 'Sin vendedor',
          p.orderNumber && `ORDEN ${p.orderNumber}`,
          x.sqDocNum && `Oferta SAP ${x.sqDocNum}`,
        ]
          .filter(Boolean)
          .join(' · '),
        motivo: `Posible orden: SAP ${x.orderDocNum || x.orderDocEntry}`,
        parecido: `Coinciden ${x.iguales} unidades (${x.enOferta} en la oferta, ${x.enOrden} en la orden)`,
      };
    })
    .filter((x) => x !== null);
}

/** @param {string} etiqueta @param {string} texto @param {string} estilo */
function nodo(etiqueta, texto, estilo) {
  const e = document.createElement(etiqueta);
  e.textContent = texto;
  e.style.cssText = estilo;
  return e;
}

const TARJETA =
  'display:block;width:100%;box-sizing:border-box;text-align:left;margin:0 0 8px;padding:12px 14px;border:1px solid rgba(0,0,0,.08);border-radius:12px;background:var(--bg-elevated,#fff);color:inherit;font:inherit';

async function leerListas() {
  const w = /** @type {any} */ (window);
  const buscar = (/** @type {string} */ id) => w.plannerPedidosCache?.get(id);
  const [revision, sugeridas] = await Promise.all(
    ['planner_ofertas_revision', 'planner_ordenes_sugeridas'].map(async (id) => {
      const items = (await w.fbDb.doc(`app_config/${id}`).get()).data()?.items;
      return Array.isArray(items) ? items : [];
    })
  );
  const posibles = filasSugeridas(sugeridas, buscar);
  const conPosible = new Set(posibles.map((x) => x.id));
  return {
    posibles,
    trabadas: filasRevision(revision, buscar).filter((x) => !conPosible.has(x.id)),
  };
}

/** @param {number} n */
function marcarConfig(n) {
  const b = document.querySelector('[data-planner-sub="config"]');
  if (b) b.textContent = n ? `Config (${n})` : 'Config';
}

/** Cuántas hay para revisar, a la vista al abrir el Planner. */
export async function avisarPlannerRevision() {
  const w = /** @type {any} */ (window);
  if (!['admin', 'gerente', 'interno'].includes(w.userRole)) return;
  try {
    const { posibles, trabadas } = await leerListas();
    marcarConfig(posibles.length + trabadas.length);
  } catch (e) {
    console.warn('[planner] aviso de ofertas para revisar', e);
  }
}

/** @param {ReturnType<typeof filasSugeridas>[number]} f */
function tarjetaPosible(f) {
  const w = /** @type {any} */ (window);
  const caja = nodo('div', '', TARJETA);
  const ver = nodo(
    'button',
    f.cliente,
    'padding:0;border:0;background:none;color:inherit;font:inherit;font-weight:600;font-size:14px;text-align:left;text-decoration:underline;cursor:pointer'
  );
  ver.addEventListener('click', () => w.openPlannerCardModal(f.id));
  const estado = nodo('div', '', 'font-size:13px;color:#b91c1c;margin-top:6px');
  estado.setAttribute('role', 'status');
  const botones = nodo('div', '', 'display:flex;flex-wrap:wrap;gap:8px;margin-top:10px');
  const boton =
    'min-height:44px;padding:0 16px;border-radius:10px;font:inherit;font-size:14px;cursor:pointer;';
  const si = /** @type {HTMLButtonElement} */ (
    nodo('button', 'Vincular', `${boton}border:0;background:#1d6fa5;color:#fff;font-weight:600`)
  );
  const no = /** @type {HTMLButtonElement} */ (
    nodo(
      'button',
      'No es esta',
      `${boton}border:1px solid rgba(0,0,0,.2);background:none;color:inherit`
    )
  );
  const enviar = async (/** @type {string} */ accion) => {
    si.disabled = true;
    no.disabled = true;
    estado.textContent = '';
    /** @type {any} */
    let r;
    try {
      const fn = w.firebase
        .app()
        .functions('southamerica-east1')
        .httpsCallable('resolvePlannerOrderCF');
      r = (await fn({ pedidoId: f.id, orderDocEntry: f.orderDocEntry, accion })).data;
    } catch (e) {
      console.error('[planner] resolver orden sugerida', e);
    }
    if (r?.ok) {
      await renderPlannerRevision();
      return;
    }
    si.disabled = false;
    no.disabled = false;
    si.textContent = 'Vincular';
    estado.textContent =
      r?.message || 'No se pudo confirmar el cambio. Volvé a abrir Config para ver cómo quedó.';
  };
  // Dos toques: un vínculo equivocado mezcla las facturas de dos pedidos.
  si.addEventListener('click', () => {
    if (si.textContent === 'Vincular') si.textContent = 'Confirmar vínculo';
    else enviar('vincular');
  });
  no.addEventListener('click', () => enviar('descartar'));
  botones.append(si, no);
  caja.append(
    ver,
    nodo('div', f.detalle, 'font-size:13px;opacity:.7;margin-top:2px'),
    nodo('div', f.motivo, 'font-size:13px;color:#b45309;margin-top:2px'),
    nodo('div', f.parecido, 'font-size:13px;margin-top:2px'),
    botones,
    estado
  );
  return caja;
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
    const { posibles, trabadas } = await leerListas();
    const cuantas = posibles.length + trabadas.length;
    marcarConfig(cuantas);
    titulo.textContent = `Ofertas para revisar (${cuantas})`;
    aviso.textContent = cuantas
      ? 'La app no las mueve sola. Compará con SAP antes de vincular.'
      : 'No hay ofertas para revisar.';
    caja.append(...posibles.map(tarjetaPosible));
    for (const f of trabadas) {
      const b = document.createElement('button');
      b.type = 'button';
      b.disabled = !f.abrible;
      b.style.cssText = `${TARJETA};cursor:pointer`;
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
/** @type {any} */ (window).avisarPlannerRevision = avisarPlannerRevision;
