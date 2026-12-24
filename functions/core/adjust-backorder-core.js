// @ts-check
/**
 * Backorder: el vendedor o el interno sube o baja de a una unidad lo que
 * esperan los clientes. Alcanza con que el pedido lo haya cargado él o que el
 * cliente sea suyo; el interno, además, los de su pareja.
 *
 * Va por el servidor porque firestore.rules no puede distinguir qué línea del
 * pedido cambia: abrir la escritura también habilitaría el stock asignado.
 * Solo toca líneas en backorder (state 'BO'). No exige stock libre: es demanda
 * pendiente y no reserva mercadería.
 */
import { PACHI_UIDS } from './caller-role-gate.js';
import { evaluatePedidoScopeInterno, makeGetRoleDoc } from './interno-scope.js';

const QTY_MAX = 10000;

/** @param {string} errorCode @param {string} message */
const rechazo = (errorCode, message) => ({ ok: false, errorCode, message });

/**
 * @param {any} pedido
 * @param {{ uid: string, role: string }} auth
 * @param {(uid: string) => Promise<any>} getRoleDoc
 */
async function puedeAjustar(pedido, auth, getRoleDoc) {
  const propios = ['assignedVendorUid', 'ownerUid', 'createdByUid', 'cargadoPorUid'];
  if (propios.some((campo) => pedido[campo] === auth.uid)) return true;
  if (auth.role !== 'interno') return false;
  return (await evaluatePedidoScopeInterno({ callerUid: auth.uid, pedido, getRoleDoc })).ok;
}

/**
 * @param {{ fbDb: any, now?: () => Date, getRoleDoc?: (uid: string) => Promise<any> }} deps
 * @param {{ pedidoId?: unknown, sku?: unknown, delta?: unknown }} payload
 * @param {{ uid: string, email: string, role: string }} auth Rol leído en el servidor.
 * @returns {Promise<{ ok: boolean, qty?: number, errorCode?: string, message?: string }>}
 */
export async function adjustBackorderCore(deps, payload, auth) {
  const { pedidoId, sku, delta } = payload || {};
  // El perfil restringido ve Backorder en solo lectura.
  if (!['vendedor', 'interno'].includes(auth.role) || PACHI_UIDS.includes(auth.uid)) {
    return rechazo('PERMISSION_DENIED', 'Tu usuario no puede cambiar cantidades de backorder.');
  }
  if (
    typeof pedidoId !== 'string' ||
    !pedidoId ||
    pedidoId.includes('/') ||
    typeof sku !== 'string' ||
    !sku.trim() ||
    (delta !== 1 && delta !== -1)
  ) {
    return rechazo(
      'VALIDATION_ERROR',
      'No se pudo leer el cambio. Cerrá Backorder y volvé a abrirlo.'
    );
  }
  const skuU = sku.trim().toUpperCase();
  const ref = deps.fbDb.collection('pedidos').doc(pedidoId);
  const getRoleDoc = deps.getRoleDoc || makeGetRoleDoc(deps.fbDb);

  return deps.fbDb.runTransaction(async (/** @type {any} */ tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return rechazo('NOT_FOUND', 'El pedido ya no existe.');
    const pedido = snap.data() || {};
    if (!(await puedeAjustar(pedido, auth, getRoleDoc))) {
      return rechazo('PERMISSION_DENIED', 'Este pedido es de otro vendedor y no lo podés cambiar.');
    }
    const lines = Array.isArray(pedido.lines) ? pedido.lines : [];
    const i = pedido.closedAt
      ? -1
      : lines.findIndex(
          (/** @type {any} */ l) =>
            l &&
            l.state === 'BO' &&
            Number(l.qtyOpen) > 0 &&
            String(l.sku || l.code || '')
              .trim()
              .toUpperCase() === skuU
        );
    if (i < 0) {
      return rechazo('NO_BACKORDER', 'Este producto ya no está en backorder para el cliente.');
    }
    const antes = Number(lines[i].qtyOpen);
    const qty = Math.max(0, antes + delta);
    if (qty > QTY_MAX) return rechazo('VALIDATION_ERROR', 'El máximo es 10.000 unidades.');

    const at = (deps.now ? deps.now() : new Date()).toISOString();
    const by = auth.email || auth.uid;
    const linea = {
      ...lines[i],
      qty: Math.max(0, (Number(lines[i].qty) || 0) + delta),
      qtyOpen: qty,
      redistributedBy: by,
      redistributedAt: at,
      redistributedBefore: antes,
      redistributedAfter: qty,
      ...(qty === 0 && {
        state: 'cancelled',
        cancelledAt: at,
        cancelledBy: by,
        cancelReason: 'ajuste-backorder-vendedor',
      }),
    };
    const historial = Array.isArray(pedido.repartoHistory) ? pedido.repartoHistory : [];
    tx.update(ref, {
      lines: lines.map((/** @type {any} */ l, /** @type {number} */ n) => (n === i ? linea : l)),
      repartoHistory: [
        ...historial,
        { sku: skuU, delta, baselineBefore: antes, newQty: qty, type: 'bo-vendedor', at, by },
      ],
      lastRepartoAt: at,
      lastRepartoBy: by,
    });
    return { ok: true, qty };
  });
}
