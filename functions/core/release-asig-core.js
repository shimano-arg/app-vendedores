// @ts-check
/**
 * §63 (2026-10-23) — releaseAsigCore
 *
 * Endpoint único server-side para los 2 flows cross-vendor que §61 (v1440)
 * destrabó con rule abierta:
 *   action='remove_item'   → §40.7 "Quitar producto" (X en modal waitlist-card).
 *   action='rechazo_cpst'  → §40.6 "cliente_rechazo_cpst" (modal delete-choice).
 *
 * Ambos mutan `pedidos` ajenos (cancelan ASIG en pedidos origen de la reserva).
 * Pre-§61 el cliente VDE no podía hacerlos (ownerUid != auth.uid). §61 abrió
 * la rule a cualquier campo whitelisted en update → riesgo de VDE malicioso.
 * §63 cierra el parche: la mutación cross-vendor va server-side con validación
 * explícita (admin/gerente/interno OR ownerUid del waitlist OR
 * assignedVendorUid del waitlist == auth.uid, patrón §44/§46/§59).
 *
 * runTransaction respeta §58 (ALL reads before ALL writes).
 *
 * Idempotente: si una línea ya está cancelled con el mismo closedReason, skip.
 * Si cambió a otro estado (BO revertida §40.5, invoiced, confirmed), skip.
 *
 * @param {{ fbDb: any, log?: Function, now?: Function, getRoleDoc?: (uid: string) => Promise<any> }} deps
 * @param {{ auth: any, action: 'remove_item'|'rechazo_cpst'|string, waitlistId: string, itemIndex?: number }} params
 */

import { evaluateCallerRole, ROLE_CHECK_UNAVAILABLE_MESSAGE } from './caller-role-gate.js';
import { collectAsigRefsForCancel, collectAsigRefsForItemCancel } from './cpst-cancel-refs.js';
import {
  evaluatePedidoScopeInterno,
  evaluateWaitlistScopeInterno,
  INTERNO_FUERA_DE_PAREJA,
  INTERNO_FUERA_DE_PAREJA_MESSAGE,
  makeGetRoleDoc,
} from './interno-scope.js';
import { exigirRolDelQueLlama, MENSAJE_FALTA_2FA } from './rol-efectivo.js';
import { releaseReservationLedgerInTransaction } from './stock-reservation-ledger-core.js';

// Código y texto alineados con MENSAJES_VENDEDOR.WAITLIST_BORRAR_SOLO_PROPIA.
const WAITLIST_BORRAR_SOLO_PROPIA = 'WAITLIST_BORRAR_SOLO_PROPIA';
const WAITLIST_BORRAR_SOLO_PROPIA_MESSAGE = 'Solo podés borrar órdenes en espera que cargaste vos.';

// PR G v1579 §Decisión-5: confirmación requerida cuando se quita el último
// producto (la waitlist queda vacía y se borra + pedido origen posiblemente
// cerrado por Decisión-4). El cliente avisa al user, user acepta, retry con
// confirmedLastItemRemoval=true.
const LAST_ITEM_NEEDS_CONFIRM = 'LAST_ITEM_NEEDS_CONFIRM';
// LOW-2: eliminado "¿Seguro?" del mensaje — el botón de confirm() del cliente
// ya hace la pregunta implícita.
const LAST_ITEM_NEEDS_CONFIRM_MESSAGE = 'Si quitás este producto la orden queda vacía y se cierra.';

// PR G v1579 §Decisión-4: cuando reciclar la última reserva (remove_item)
// deja el pedido origen sin líneas abiertas, se cierra en la misma tx.
const CLOSED_REASON_EMPTY_AFTER_REMOVE = 'empty_after_asig_recycle_v1579';

/** Error with code — compatible con HttpsError pero sin importar firebase-functions. */
/**
 * @param {string} code
 * @param {string} message
 * @param {any} [details]
 */
function mkErr(code, message, details) {
  const e = /** @type {any} */ (new Error(message));
  e._errorCode = code;
  if (details) e._errorDetails = details;
  return e;
}

/** trim + mayúsculas (§46). @param {any} v */
function normCardCode(v) {
  return String(v || '')
    .trim()
    .toUpperCase();
}

export async function releaseAsigCore(/** @type {any} */ deps, /** @type {any} */ params) {
  const now = deps && typeof deps.now === 'function' ? deps.now() : Date.now();
  const nowIso = new Date(now).toISOString();
  const { auth, action, waitlistId, itemIndex } = params || {};
  // PR G v1579 §Decisión-5: flag explícito para proceder cuando se quita el
  // último producto (la waitlist queda vacía → se borra + pedido origen
  // potencialmente cerrado por Decisión-4). Default false: el servidor rebota
  // con LAST_ITEM_NEEDS_CONFIRM si el flag no viene. El cliente lo setea
  // tras mostrar confirm().
  const confirmedLastItemRemoval = !!(params && params.confirmedLastItemRemoval);

  // === INPUT VALIDATION ===
  if (!auth || !auth.uid) throw mkErr('unauthenticated', 'login requerido');
  if (action !== 'remove_item' && action !== 'rechazo_cpst') {
    throw mkErr('invalid-argument', "action debe ser 'remove_item' o 'rechazo_cpst'");
  }
  if (!waitlistId || typeof waitlistId !== 'string') {
    throw mkErr('invalid-argument', 'waitlistId requerido');
  }
  if (action === 'remove_item') {
    if (typeof itemIndex !== 'number' || itemIndex < 0 || !Number.isFinite(itemIndex)) {
      throw mkErr('invalid-argument', 'itemIndex requerido para remove_item');
    }
  }

  // === FETCH ROLE ===
  let role = '';
  /** @type {any} */
  let roleData = null;
  try {
    const r = await exigirRolDelQueLlama(deps.fbDb, auth, { exigir: deps.exigir2fa });
    roleData = r.data;
    role = r.role || '';
  } catch (e) {
    if (/** @type {any} */ (e)?.details?.errorCode === 'ADMIN_2FA_REQUIRED') {
      throw mkErr('permission-denied', MENSAJE_FALTA_2FA, { errorCode: 'ADMIN_2FA_REQUIRED' });
    }
    // Lectura de rol fallida: rechazo reintentable (falla cerrada). El
    // detalle queda en el log del servidor, no en el mensaje al cliente.
    if (deps.log) {
      deps.log('releaseAsigCore roles/{uid} read failed', {
        uid: auth.uid,
        err: (e && e.message) || String(e),
      });
    }
    throw mkErr('unavailable', ROLE_CHECK_UNAVAILABLE_MESSAGE, {
      errorCode: 'ROLE_CHECK_UNAVAILABLE',
    });
  }

  // === FETCH WAITLIST (snapshot inicial fuera de la tx para pre-validar) ===
  const wRef = deps.fbDb.collection('revision_waitlist').doc(waitlistId);
  const wSnapInitial = await wRef.get();
  if (!wSnapInitial.exists) throw mkErr('not-found', 'waitlist no existe');
  const w = Object.assign({ _id: waitlistId }, wSnapInitial.data() || {});

  // === PERMISSION CHECK ===
  // admin/gerente → OK siempre.
  // interno → solo órdenes propias o de su VDE pareja (auditoría 2026-11-25).
  //   Además deja de operar entre clientes (mismo chequeo que el vendedor).
  // vendedor → ownerUid del waitlist O assignedVendorUid del waitlist (§44/§46).
  const isPrivileged = role === 'admin' || role === 'gerente';
  // Un solo getRoleDoc por invocación (cache compartido entre el chequeo de
  // la orden y el de cada pedido de origen).
  const getRoleDoc = deps.getRoleDoc || makeGetRoleDoc(deps.fbDb);
  if (role === 'interno') {
    const scope = await evaluateWaitlistScopeInterno({
      callerUid: auth.uid,
      waitlist: w,
      getRoleDoc,
    });
    if (!scope.ok) {
      if (deps.log) {
        deps.log('releaseAsigCore interno fuera de pareja', {
          uid: auth.uid,
          waitlistId,
          reason: scope.reason,
        });
      }
      throw mkErr('permission-denied', INTERNO_FUERA_DE_PAREJA_MESSAGE, {
        errorCode: INTERNO_FUERA_DE_PAREJA,
      });
    }
  }
  // N5 (auditoría 2026-11-25): rechazo_cpst borra la orden en espera. El
  // interno solo puede borrar órdenes propias (mismo criterio que el delete
  // de firestore.rules); sobre una orden de su pareja se rechaza antes de
  // leer o escribir pedidos. remove_item sigue permitido sobre la pareja
  // (es una edición; si era el último producto, la orden queda vacía y se
  // borra, residual documentado).
  if (role === 'interno' && action === 'rechazo_cpst') {
    const scopeDel = await evaluateWaitlistScopeInterno({
      callerUid: auth.uid,
      waitlist: w,
      getRoleDoc,
    });
    if (scopeDel.via !== 'propio') {
      const userEmailDel = String((auth.token && auth.token.email) || '').toLowerCase();
      // Registro del rechazo con await (§64.2): existe antes de responder.
      try {
        await deps.fbDb.collection('operations_log').add({
          type: 'release_asig_rejected',
          errorCode: WAITLIST_BORRAR_SOLO_PROPIA,
          severity: 'warning',
          aborted: true,
          action,
          waitlistId,
          waitlistCardCode: w.clientCardCode || null,
          waitlistOrderNumber: w.orderNumber || null,
          itemIndex: null,
          reason: scopeDel.ok ? 'orden_de_pareja' : scopeDel.reason,
          userId: auth.uid,
          userEmail: userEmailDel,
          role,
          via: 'releaseAsigCF',
          timestamp: new Date(now),
        });
      } catch (_logErr) {
        if (deps.log) {
          deps.log('releaseAsigCore operations_log write failed', {
            errorCode: WAITLIST_BORRAR_SOLO_PROPIA,
          });
        }
      }
      throw mkErr('permission-denied', WAITLIST_BORRAR_SOLO_PROPIA_MESSAGE, {
        errorCode: WAITLIST_BORRAR_SOLO_PROPIA,
      });
    }
  }
  const isInternoEnScope = role === 'interno';
  // SEC F1A-H12 (2026-11-24): ser ownerUid de la orden ya no alcanza; el
  // dueño tiene que tener además un rol aprobado (un usuario degradado a
  // unassigned/viewer que quedó como ownerUid no libera ASIG).
  const isOwner = w.ownerUid === auth.uid && evaluateCallerRole(roleData, auth.uid).ok;
  const isAssignedVendor = role === 'vendedor' && w.assignedVendorUid === auth.uid;
  if (!isPrivileged && !isInternoEnScope && !isOwner && !isAssignedVendor) {
    // Sin rol aprobado → ROLE_REQUIRED (mensaje de rol); con rol aprobado pero
    // sin vínculo con la orden → RELEASE_PERMISSION_DENIED.
    const roleCheck = evaluateCallerRole(roleData, auth.uid);
    if (!roleCheck.ok) {
      throw mkErr('permission-denied', roleCheck.message, {
        errorCode: 'ROLE_REQUIRED',
        reason: roleCheck.reason,
      });
    }
    throw mkErr(
      'permission-denied',
      'solo admin, gerente, Pablo o el vendedor del cliente (ownerUid/assignedVendorUid) puede operar',
      { errorCode: 'RELEASE_PERMISSION_DENIED' }
    );
  }

  // === EXTRACT REFS ===
  const items = Array.isArray(w.items) ? w.items.slice() : [];
  /** @type {Array<any>} */
  let refs;
  /** @type {Array<any> | null} */
  let itemsAfter = null;
  if (action === 'rechazo_cpst') {
    refs = collectAsigRefsForCancel(w);
  } else {
    if (/** @type {number} */ (itemIndex) >= items.length) {
      throw mkErr('invalid-argument', 'itemIndex fuera de rango');
    }
    refs = collectAsigRefsForItemCancel(w, /** @type {number} */ (itemIndex));
    itemsAfter = items.filter((/** @type {any} */ _, /** @type {number} */ i) => i !== itemIndex);
  }

  const closedReason =
    action === 'rechazo_cpst' ? 'cliente_rechazo_cpst' : 'quitado_por_vendedor_cpst';
  const userEmail = String((auth.token && auth.token.email) || '').toLowerCase();

  // PR G v1579 §Decisión-5 (2026-11-25): si remove_item deja la waitlist vacía,
  // exigir flag explícito de confirmación. El cliente avisa al user antes y
  // retry con flag=true. Aplica a todos los roles (decisión A pregunta 2 PR G).
  if (
    action === 'remove_item' &&
    itemsAfter &&
    itemsAfter.length === 0 &&
    !confirmedLastItemRemoval
  ) {
    // MEDIUM-1 (adversarial PR G): AWAIT del log por §64.2 — es un rechazo
    // real del CF (el cliente recibe HttpsError failed-precondition). El log
    // garantiza audit del rechazo antes de que la invocación termine.
    try {
      await deps.fbDb.collection('operations_log').add({
        type: 'release_asig_last_item_needs_confirm',
        errorCode: LAST_ITEM_NEEDS_CONFIRM,
        severity: 'info',
        waitlistId,
        waitlistCardCode: w.clientCardCode || null,
        waitlistOrderNumber: w.orderNumber || null,
        itemIndex: itemIndex,
        refsCount: (refs || []).length,
        userId: auth.uid,
        userEmail,
        role,
        via: 'releaseAsigCF',
        timestamp: new Date(now),
      });
    } catch (_logErr) {
      /* non-fatal: no bloqueamos el throw por un fallo de log */
    }
    throw mkErr('failed-precondition', LAST_ITEM_NEEDS_CONFIRM_MESSAGE, {
      errorCode: LAST_ITEM_NEEDS_CONFIRM,
      refsCount: (refs || []).length,
      cantidadAsig: (refs || []).reduce((s, r) => s + (Number(r && r.qtyAsignada) || 0), 0),
      orderNumber: w.orderNumber || null,
      clientName: w.clientName || null,
    });
  }

  // === TRANSACTION (§58: ALL reads before ALL writes) ===
  /** @type {any} */
  let result;
  try {
    result = await deps.fbDb.runTransaction(async (/** @type {any} */ tx) => {
      // --- READS ---
      const wReSnap = await tx.get(wRef);
      if (!wReSnap.exists) {
        // Caso borde: waitlist desapareció entre el pre-fetch y la tx (otro user borró).
        // Si venimos de rechazo_cpst/remove_item (último item), es equivalente al goal → OK.
        // Si venimos de remove_item parcial, es error (ya no podemos mutar items).
        if (action === 'remove_item' && itemsAfter && itemsAfter.length > 0) {
          throw mkErr('aborted', 'waitlist desaparecio mid-transaccion');
        }
        // En otros casos: idempotente, devolvemos 0.
        return { unitsCancelled: 0, linesCancelled: 0, pedidosMutated: 0, waitlistDeleted: true };
      }
      /** @type {Map<string, {ref: any, exists: boolean, data: any}>} */
      const snapshots = new Map();
      for (const r of refs) {
        if (!r || !r.pedidoId) continue;
        if (snapshots.has(r.pedidoId)) continue; // dedup pedidos
        const pRef = deps.fbDb.collection('pedidos').doc(r.pedidoId);
        const pSnap = await tx.get(pRef);
        snapshots.set(r.pedidoId, {
          ref: pRef,
          exists: pSnap.exists,
          data: pSnap.data() || null,
        });
      }

      // Alcance del interno sobre CADA pedido de origen que se va a modificar
      // (revisión 2026-11-25): que la orden sea propia o de la pareja no
      // alcanza, los pedidos de origen también tienen que serlo. Se evalúa
      // con los datos leídos en esta transacción y antes de cualquier
      // escritura (§58). Si alguno queda fuera, se aborta todo sin escribir.
      // Las lecturas de roles son fuera de la transacción (no son tx.get).
      if (role === 'interno') {
        /** @type {Array<{pedidoId: string, reason: string}>} */
        const fueraDeAlcance = [];
        for (const [pedidoId, snap] of snapshots) {
          if (!snap.exists) continue; // no se modifica
          const sc = await evaluatePedidoScopeInterno({
            callerUid: auth.uid,
            pedido: snap.data || {},
            getRoleDoc,
          });
          if (!sc.ok) fueraDeAlcance.push({ pedidoId, reason: sc.reason });
        }
        if (fueraDeAlcance.length > 0) {
          throw mkErr('permission-denied', INTERNO_FUERA_DE_PAREJA_MESSAGE, {
            errorCode: INTERNO_FUERA_DE_PAREJA,
            _problems: fueraDeAlcance,
          });
        }
      }

      // --- COMPUTE (no tx writes yet) ---
      let unitsCancelled = 0;
      let linesCancelled = 0;
      /** @type {Array<{sku:string, warehouse:number, delta:number}>} */
      const ledgerDeltas = [];
      /** @type {Map<string, Array<any>>} */
      const refsByPedido = new Map();
      for (const r of refs) {
        if (!r || !r.pedidoId) continue;
        if (!refsByPedido.has(r.pedidoId)) refsByPedido.set(r.pedidoId, []);
        /** @type {Array<any>} */ (refsByPedido.get(r.pedidoId)).push(r);
      }
      /** @type {Array<{ref: any, newLines: Array<any>}>} */
      const pedidoWrites = [];
      /** @type {Array<{pedidoId:string, reason:string}>} */
      const clientCheckProblems = [];
      const waitlistCardCode = normCardCode(w.clientCardCode);
      for (const [pedidoId, refsForPed] of refsByPedido) {
        const snap = snapshots.get(pedidoId);
        if (!snap || !snap.exists) continue;
        const data = snap.data || {};
        // SEC-M6 (2026-11-19): solo se mutan pedidos del mismo cliente que la
        // orden en espera. Admin/gerente/interno pueden operar entre clientes
        // (reconciliación legítima); el resto no.
        //
        // Ajuste post-revisión (2026-11-24): si para un no privilegiado algún
        // pedido de origen no se puede verificar (falta el cardCode de la orden
        // o del pedido) o es de otro cliente, la operación se aborta ENTERA
        // antes de escribir. Nunca se devuelve éxito parcial con la orden ya
        // modificada o borrada y la reserva todavía viva.
        if (!isPrivileged) {
          const pedidoCardCode = normCardCode(data.clientCardCode);
          let problem = '';
          if (!waitlistCardCode) problem = 'waitlist_sin_cardCode';
          else if (!pedidoCardCode) problem = 'pedido_sin_cardCode';
          else if (pedidoCardCode !== waitlistCardCode) problem = 'cross_client_cardCode_mismatch';
          if (problem) {
            clientCheckProblems.push({ pedidoId, reason: problem });
            continue;
          }
        }
        /** @type {Array<any>} */
        const newLines = Array.isArray(data.lines)
          ? data.lines.map((/** @type {any} */ l) => Object.assign({}, l))
          : [];
        let changed = false;
        for (const r of refsForPed) {
          const li = Number(r.lineIndex);
          const line = newLines[li];
          if (!line) continue;
          // Idempotencia: ya cancelled con closedReason del set §40.6/§40.7 → skip.
          if (
            line.state === 'cancelled' &&
            (line.closedReason === 'cliente_rechazo_cpst' ||
              line.closedReason === 'quitado_por_vendedor_cpst')
          ) {
            continue;
          }
          // Solo cancel si ASIG vigente. Otros estados (BO revertida §40.5,
          // invoiced, confirmed) NO los tocamos.
          if (line.state !== 'ASIG') continue;
          const prevQo = Number(line.qtyOpen) || 0;
          unitsCancelled += prevQo;
          linesCancelled += 1;
          ledgerDeltas.push({
            sku: String(line.code || '').toUpperCase(),
            warehouse: line.enTransito === true ? 12 : 11,
            delta: -prevQo,
          });
          newLines[li] = Object.assign({}, line, {
            state: 'cancelled',
            qtyOpen: 0,
            qtyCancelled: (Number(line.qtyCancelled) || 0) + prevQo,
            closedReason,
            cancelledAt: nowIso,
            cancelledBy: userEmail,
            asigReserva: false,
          });
          changed = true;
        }
        if (changed) {
          pedidoWrites.push({ ref: snap.ref, newLines });
        }
      }

      // Abortar ANTES de cualquier escritura (la tx no escribe nada).
      if (clientCheckProblems.length > 0) {
        const hasMismatch = clientCheckProblems.some(
          (p) => p.reason === 'cross_client_cardCode_mismatch'
        );
        if (hasMismatch) {
          throw mkErr(
            'permission-denied',
            'La reserva pertenece a otro cliente; no se modificó nada.',
            { errorCode: 'RELEASE_CROSS_CLIENT', _problems: clientCheckProblems }
          );
        }
        throw mkErr(
          'failed-precondition',
          'Faltan datos del cliente en la orden o en el pedido de origen; no se modificó nada.',
          { errorCode: 'CLIENT_DATA_MISSING', _problems: clientCheckProblems }
        );
      }

      await releaseReservationLedgerInTransaction({
        tx,
        fbDb: deps.fbDb,
        deltas: ledgerDeltas,
        nowIso,
        mutation: 'releaseAsigCore',
      });

      // --- WRITES ---
      // PR G v1579 §Decisión-4 (2026-11-25): cuando reciclar la última reserva
      // (action='remove_item') deja el pedido origen SIN líneas abiertas,
      // cerrarlo en esta misma tx con closedReason + log. Scope A pregunta 1:
      // solo aplica a remove_item (no a rechazo_cpst ni a otros flows).
      // MEDIUM-4 (adversarial PR G): fusión de los 2 tx.update en uno solo.
      // Cualquier línea con qtyOpen>0 en CUALQUIER estado (BO/confirmed/invoiced)
      // evita el cierre; solo cerramos cuando TODAS las líneas quedaron en
      // qtyOpen=0 tras remove_item.
      const pedidosCerradosPorVacio = [];
      for (const pw of pedidoWrites) {
        /** @type {any} */
        const patch = { lines: pw.newLines, updatedAt: nowIso };
        if (action === 'remove_item') {
          const anyOpen = (pw.newLines || []).some(
            (/** @type {any} */ l) => l && Number(l.qtyOpen) > 0
          );
          if (!anyOpen) {
            patch.closedAt = nowIso;
            patch.closedReason = CLOSED_REASON_EMPTY_AFTER_REMOVE;
            patch.closedBy = auth.uid;
            patch.closedByEmail = userEmail;
            pedidosCerradosPorVacio.push(pw.ref.id);
          }
        }
        tx.update(pw.ref, patch);
      }
      // Waitlist mutation.
      let waitlistDeleted = false;
      if (action === 'rechazo_cpst') {
        tx.delete(wRef);
        waitlistDeleted = true;
      } else {
        if (!itemsAfter || itemsAfter.length === 0) {
          tx.delete(wRef);
          waitlistDeleted = true;
        } else {
          tx.update(wRef, { items: itemsAfter, updatedAt: nowIso });
        }
      }
      return {
        unitsCancelled,
        linesCancelled,
        pedidosMutated: pedidoWrites.length,
        waitlistDeleted,
        pedidosCerradosPorVacio, // v1579 §Decisión-4
      };
    });
  } catch (e) {
    const ex = /** @type {any} */ (e);
    const det = ex && ex._errorDetails;
    if (
      det &&
      (det.errorCode === 'CLIENT_DATA_MISSING' ||
        det.errorCode === 'RELEASE_CROSS_CLIENT' ||
        det.errorCode === INTERNO_FUERA_DE_PAREJA)
    ) {
      const problems = Array.isArray(det._problems) ? det._problems : [];
      // Registro del rechazo con await (§64.2): existe antes de responder.
      try {
        await deps.fbDb.collection('operations_log').add({
          type:
            det.errorCode === 'RELEASE_CROSS_CLIENT'
              ? 'sec_m6_idor_cross_client_skipped'
              : 'release_asig_rejected',
          errorCode: det.errorCode,
          severity: 'warning',
          aborted: true,
          action,
          waitlistId,
          waitlistCardCode: w.clientCardCode || null,
          waitlistOrderNumber: w.orderNumber || null,
          itemIndex: action === 'remove_item' ? itemIndex : null,
          skipped: problems,
          skippedCount: problems.length,
          userId: auth.uid,
          userEmail,
          role,
          via: 'releaseAsigCF',
          timestamp: new Date(now),
        });
      } catch (_logErr) {
        if (deps.log)
          deps.log('releaseAsigCore operations_log write failed', { errorCode: det.errorCode });
      }
      // El detalle interno (_problems) no viaja al cliente.
      throw mkErr(ex._errorCode, ex.message, { errorCode: det.errorCode });
    }
    throw e;
  }

  // === OPERATIONS LOG (con await: en Gen 2 un add sin esperar se puede perder) ===
  try {
    await deps.fbDb.collection('operations_log').add({
      type:
        action === 'rechazo_cpst'
          ? 'cpst_cancel_asig_cliente_rechazo'
          : 'cpst_item_removed_release',
      cliente: w.clientName || null,
      cardCode: w.clientCardCode || null,
      orderNumber: w.orderNumber || null,
      waitlistId,
      itemIndex: action === 'remove_item' ? itemIndex : null,
      unidadesCanceladas: result.unitsCancelled,
      lineasCanceladas: result.linesCancelled,
      pedidosMutados: result.pedidosMutated,
      waitlistDeleted: result.waitlistDeleted || false,
      pedidosCerradosPorVacio: result.pedidosCerradosPorVacio || [], // v1579 §Decisión-4
      userId: auth.uid,
      userEmail,
      role,
      via: 'releaseAsigCF',
      timestamp: new Date(now),
    });
  } catch (_logErr) {
    // No bloquea: la operación ya se aplicó.
  }

  // PR G v1579 §Decisión-4: log separado por cada pedido cerrado por vaciar.
  if (
    result &&
    Array.isArray(result.pedidosCerradosPorVacio) &&
    result.pedidosCerradosPorVacio.length
  ) {
    for (const pid of result.pedidosCerradosPorVacio) {
      try {
        await deps.fbDb.collection('operations_log').add({
          type: 'pedido_closed_empty_after_release',
          pedidoId: pid,
          waitlistId,
          waitlistOrderNumber: w.orderNumber || null,
          waitlistCardCode: w.clientCardCode || null,
          closedReason: CLOSED_REASON_EMPTY_AFTER_REMOVE,
          triggeredBy: auth.uid,
          triggeredByEmail: userEmail,
          role,
          via: 'releaseAsigCF',
          timestamp: new Date(now),
        });
      } catch (_logErr) {
        /* no bloquea */
      }
    }
  }

  return Object.assign({ ok: true }, result);
}
