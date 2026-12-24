// @ts-check
/**
 * v1649 (2026-12-13): cards virtuales del modal "Reparto de ingresos".
 *
 * Contexto: el modal lista docs de `ingresos_reparto` con status
 * pending/in_progress (creados por `onDep11IncreaseCreateReparto` cuando
 * sube el dep 11 o por `reconcileRepartosFaltantes` con físico > 0).
 *
 * Problema reportado por Mariano (2026-12-13): SKUs en estado "SIN
 * REPOSICIÓN" en el modal Backorder — con clientes esperando — no aparecen
 * en Reparto porque no existe doc activo, y Pablo/admin no puede repartir
 * manualmente cuando llega mercadería off-system.
 *
 * Fix: proyectar "cards virtuales" cliente-side a partir de `globalPedidos`
 * para los SKUs con BO vigente SIN ingreso activo. Al aplicar reparto sobre
 * un card virtual, `applyRepartoManualCF` detecta `virtual:true` y crea el
 * doc `ingresos_reparto` on-demand con source='manual-sin-fisico'.
 */

/**
 * @typedef {Object} ClienteBOLive
 * @property {string} pedidoId
 * @property {number} lineIndex
 * @property {string} clientCardCode
 * @property {string} clientName
 * @property {string} [clientLocality]
 * @property {string} [clientProvince]
 * @property {number} qtyBackorder
 * @property {string|null} [pedidoCreatedAt]
 */

/**
 * @typedef {Object} VirtualIngreso
 * @property {string} _id        — pseudo-id "virtual-{SKU}" (no es doc Firestore)
 * @property {string} sku
 * @property {number} qtyIngresada  — 0 (sin físico)
 * @property {ClienteBOLive[]} clientesBO
 * @property {number} clientesCount
 * @property {string} status     — 'virtual' (no es status Firestore)
 * @property {string} source     — 'cliente-virtual-sin-fisico'
 * @property {boolean} _virtual  — true (flag detectado por renderer + apply)
 */

const VIRTUAL_ID_PREFIX = 'virtual-';
const VIRTUAL_SOURCE = 'cliente-virtual-sin-fisico';

/**
 * Deriva cards virtuales a partir de pedidos abiertos + Set de SKUs que
 * ya tienen ingreso real activo (dedupe para no duplicar visualmente).
 *
 * Reglas:
 *  - Skippea pedidos sin `_fsId` (no persistidos).
 *  - Skippea pedidos con `closedAt` (cerrados).
 *  - Incluye pedidos ya enviados a SAP: su BO sigue pendiente y así lo
 *    cuentan el modal Backorder y los ingresos reales (v1340).
 *  - Skippea lines con `state !== 'BO'` (solo backorder vigente).
 *  - Skippea SKUs ya presentes en `skusConIngresoActivo` (hay doc real).
 *  - Agrupa por SKU; dentro, una entrada `clientesBO` por cada línea BO.
 *
 * Nota: NO consolida por cliente (a diferencia de `consolidateClientesBO`).
 * El card de UI aplica esa consolidación al render para preservar la
 * compatibilidad con el flow de `distributeQtyFifo`.
 *
 * @param {Array<any>} pedidos — `globalPedidos` o shape equivalente
 * @param {Set<string>|Iterable<string>} skusConIngresoActivo — SKUs upper-case
 * @returns {VirtualIngreso[]}
 */
export function buildVirtualRepartoCards(pedidos, skusConIngresoActivo) {
  if (!Array.isArray(pedidos) || pedidos.length === 0) return [];
  const skuSet =
    skusConIngresoActivo instanceof Set
      ? skusConIngresoActivo
      : new Set(
          Array.from(skusConIngresoActivo || [])
            .map((s) =>
              String(s || '')
                .toUpperCase()
                .trim()
            )
            .filter(Boolean)
        );
  /** @type {Map<string, VirtualIngreso>} */
  const bySku = new Map();
  for (const p of pedidos) {
    if (!p || !p._fsId) continue;
    if (p.closedAt) continue;
    const lines = Array.isArray(p.lines) ? p.lines : [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (!l) continue;
      if (l.state !== 'BO') continue;
      const sku = String(l.code || '')
        .toUpperCase()
        .trim();
      if (!sku) continue;
      if (skuSet.has(sku)) continue;
      // Shape de línea en globalPedidos: `qtyOpen` es la cantidad pendiente
      // vigente; `qty` es la original. Patrón recurrente del codebase
      // (ver index.html:7334, :16595): `qtyOpen != null ? qtyOpen : qty`.
      // Alineado para que `_repartoFiltrarClientesVivos` no sobreescriba a 0.
      const qty = Number(l.qtyOpen != null ? l.qtyOpen : l.qty) || 0;
      if (qty <= 0) continue;
      let ing = bySku.get(sku);
      if (!ing) {
        ing = {
          _id: VIRTUAL_ID_PREFIX + sku,
          sku,
          qtyIngresada: 0,
          clientesBO: [],
          clientesCount: 0,
          status: 'virtual',
          source: VIRTUAL_SOURCE,
          _virtual: true,
        };
        bySku.set(sku, ing);
      }
      ing.clientesBO.push({
        pedidoId: p._fsId,
        lineIndex: i,
        clientCardCode: String(p.cardCode || p.clientCardCode || ''),
        clientName: String(p.clientName || p.cardName || ''),
        clientLocality: String(p.clientLocality || ''),
        clientProvince: String(p.clientProvince || ''),
        qtyBackorder: qty,
        pedidoCreatedAt: p.createdAt || null,
      });
    }
  }
  for (const ing of bySku.values()) {
    ing.clientesCount = ing.clientesBO.length;
  }
  return Array.from(bySku.values());
}

/**
 * @param {any} ing
 * @returns {boolean}
 */
export function isVirtualIngreso(ing) {
  return !!(ing && ing._virtual === true);
}

/**
 * Ingreso de mercadería en tránsito (dep 12).
 * @param {any} ing
 * @returns {boolean}
 */
export function esIngresoTransito(ing) {
  return !!ing && (Number(ing.warehouse) === 12 || ing.source === 'dep12');
}

/**
 * Ingresos que corresponde mostrar en Reparto: uno por SKU y depósito (el más
 * nuevo). Los de tránsito con dep 12 en 0 ya llegaron o se cancelaron: no van.
 *
 * @param {Array<any>} ingresos - docs activos de `ingresos_reparto`.
 * @param {(sku: string) => number|null} getTransito - null: stock sin cargar.
 * @returns {{ vigentes: Array<any>, ocultos: Array<any> }}
 */
export function separarIngresosVigentes(ingresos, getTransito) {
  /** @type {Map<string, any>} */
  const porClave = new Map();
  /** @type {Array<any>} */
  const ocultos = [];
  for (const ing of Array.isArray(ingresos) ? ingresos : []) {
    if (!ing) continue;
    const sku = String(ing.sku || '')
      .toUpperCase()
      .trim();
    const transito = esIngresoTransito(ing);
    if (transito) {
      const qty = getTransito(sku);
      if (qty != null && !(Number(qty) > 0)) {
        ocultos.push(ing);
        continue;
      }
    }
    const clave = sku + (transito ? '|12' : '|11');
    const otro = porClave.get(clave);
    if (!otro) {
      porClave.set(clave, ing);
      continue;
    }
    const esMasNuevo = String(ing.detectedAt || '') > String(otro.detectedAt || '');
    porClave.set(clave, esMasNuevo ? ing : otro);
    ocultos.push(esMasNuevo ? otro : ing);
  }
  return { vigentes: Array.from(porClave.values()), ocultos };
}

export const VIRTUAL_INGRESO_ID_PREFIX = VIRTUAL_ID_PREFIX;
export const VIRTUAL_INGRESO_SOURCE = VIRTUAL_SOURCE;
