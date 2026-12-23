// @ts-check
/**
 * Depósito NUR: guarda los remitos de la planilla, los enlaza con su pedido y
 * deja en cada pedido el resumen que muestra el Planner.
 *
 * Enlace: remito → factura (SAP, DeliveryNotes) → pedido
 * (sapLinkage.appliedInvoiceDocEntries). A SAP solo se le consulta por los
 * remitos que todavía no tienen factura.
 *
 * Escribe lo mínimo: cada escritura en `pedidos` despierta varios procesos. Un
 * índice con la huella de cada remito evita releer los que no cambiaron. Nada
 * se borra: si un remito desaparece de la planilla queda su último estado.
 */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { estaPendiente, resumenPedido } from './deposito-nur-estado-core.js';
import { sapGet, sapLogin, sapLogout } from './sap-sl-client.js';

/** @typedef {import('./deposito-nur-planilla-core.js').RemitoLeido} RemitoLeido */
/** @typedef {import('./deposito-nur-planilla-core.js').Aviso} Aviso */
/** @typedef {import('./deposito-nur-estado-core.js').Salida} Salida */
/** @typedef {import('./deposito-nur-planilla-core.js').SalidaLeida} SalidaLeida */
/** `proximo` 0: todavía no se intentó. `ok`: enlazado, se sigue mirando por si falta otro pedido. */
/** @typedef {{desde: number, proximo: number, ok?: boolean}} Pendiente */
/**
 * @typedef {Object} DepositoDeps
 * @property {any} fbDb
 * @property {(url: string, init?: RequestInit) => Promise<Response>} fetch
 * @property {{url: string, companyDB: string, userName: string, password: string}} sapConfig
 * @property {() => Promise<{remitos: Map<string, RemitoLeido>, avisos: Aviso[]}>} leerPlanilla
 * @property {{tomar: (d: any) => Promise<any>, devolver: (s: any, ok: boolean, d: any) => Promise<void>}} [sesion]
 * @property {(msg: string, extra?: Record<string, unknown>) => void} [log]
 * @property {() => Date} [now]
 */

export const REMITOS = 'remitos_nur';
export const INDICE = `${REMITOS}/_indice`;

const HORA_MS = 60 * 60 * 1000;
const DIA_MS = 24 * HORA_MS;
const POR_CORRIDA = 200;
const A_LA_VEZ = 10;
const POR_CONSULTA_SAP = 20; // Service Layer no entrega más por página.
const POR_CONSULTA_FS = 30;
const DIAS_NUEVOS = 90;
const DIAS_REINTENTO = 7;
const MAX_HISTORIAL = 50;
/** Más salidas borradas que estas en una lectura es una planilla rota, no correcciones. */
const MAX_VUELTAS = 20;

/** @template T @param {T[]} lista @param {number} n @returns {T[][]} */
const enGrupos = (lista, n) =>
  Array.from({ length: Math.ceil(lista.length / n) }, (_, i) => lista.slice(i * n, i * n + n));

/** @template T @param {T[]} lista @param {(x: T) => Promise<void>} hacer */
async function deADiez(lista, hacer) {
  for (const grupo of enGrupos(lista, A_LA_VEZ)) await Promise.all(grupo.map(hacer));
}

/** @param {RemitoLeido} r */
const huella = (r) => createHash('sha1').update(JSON.stringify(r)).digest('base64').slice(0, 10);

/** Un remito desconocido y viejo no interesa: ya no está en el tablero. */
/** @param {RemitoLeido} r @param {number} ahoraMs */
function esReciente(r, ahoraMs) {
  const fechas = [r.salida, r.segundaSalida]
    .flatMap((s) => [s?.recibidoEl, s?.despachadoEl, s?.entregadoEl])
    .filter(Boolean)
    .map((f) => Date.parse(/** @type {string} */ (f)));
  return !fechas.length || Math.max(...fechas) >= ahoraMs - DIAS_NUEVOS * DIA_MS;
}

/**
 * Facturas de cada remito. Los anulados y los que no salen de una factura no
 * vuelven en el resultado.
 * @param {any} session
 * @param {Pick<DepositoDeps, 'fetch' | 'sapConfig'>} deps
 * @param {string[]} remitos
 * @returns {Promise<Map<string, number[]>>}
 */
export async function buscarFacturas(session, deps, remitos) {
  /** @type {Map<string, number[]>} */
  const out = new Map();
  for (const grupo of enGrupos(remitos, POR_CONSULTA_SAP)) {
    const filtro = grupo.map((r) => `FolioNumberFrom eq ${Number(r)}`).join(' or ');
    const r = await sapGet(
      session,
      `/b1s/v1/DeliveryNotes?$filter=${encodeURIComponent(filtro)}` +
        `&$select=${encodeURIComponent('FolioNumberFrom,Cancelled,DocumentLines')}&$top=${POR_CONSULTA_SAP}`,
      /** @type {any} */ (deps)
    );
    if (r.status !== 200 || !Array.isArray(r.body?.value)) {
      throw new Error(`DeliveryNotes status=${r.status}`);
    }
    for (const d of r.body.value) {
      const remito = String(d.FolioNumberFrom);
      if (!grupo.includes(remito) || String(d.Cancelled) === 'tYES') continue;
      const facturas = (Array.isArray(d.DocumentLines) ? d.DocumentLines : [])
        .filter((/** @type {any} */ l) => Number(l?.BaseType) === 13 && Number(l.BaseEntry) > 0)
        .map((/** @type {any} */ l) => Number(l.BaseEntry));
      if (facturas.length) {
        out.set(remito, [...new Set([...(out.get(remito) || []), ...facturas])]);
      }
    }
  }
  return out;
}

/**
 * Documentos de una colección que tienen alguna de esas facturas.
 * @param {any} fbDb
 * @param {string} coleccion
 * @param {string} campo
 * @param {number[]} facturas
 */
async function conFacturas(fbDb, coleccion, campo, facturas) {
  /** @type {Map<string, any>} */
  const out = new Map();
  for (const grupo of enGrupos([...new Set(facturas)], POR_CONSULTA_FS)) {
    const snap = await fbDb.collection(coleccion).where(campo, 'array-contains-any', grupo).get();
    snap.forEach((/** @type {any} */ d) => out.set(d.id, d.data() || {}));
  }
  return out;
}

const CAMPOS = /** @type {const} */ (['estado', 'recibidoEl', 'despachadoEl', 'entregadoEl']);

/**
 * Una fecha cargada que no se entiende no borra la que ya se sabía.
 * @param {SalidaLeida | null} leida
 * @param {Salida | null | undefined} antes
 * @returns {Salida | null}
 */
function salidaCon(leida, antes) {
  if (!leida) return antes || null;
  const { noLeidos = [], ...s } = leida;
  for (const c of /** @type {const} */ (['recibidoEl', 'despachadoEl', 'entregadoEl'])) {
    if (noLeidos.includes(c)) s[c] = antes?.[c] || null;
  }
  if (s.entregadoEl) s.estado = 'entregado';
  else if (s.despachadoEl) s.estado = 'despachado';
  return s;
}

/**
 * Documento del remito con lo nuevo de la planilla y qué cambió.
 * @param {any} anterior
 * @param {RemitoLeido} leido
 * @param {string} ahora
 */
function mezclar(anterior, leido, ahora) {
  // Si corrigen la categoría de bike a pesca, hay que buscarlo.
  const enlace = anterior?.enlace === 'no_aplica' && leido.categoria ? null : anterior?.enlace;
  const doc = {
    remito: leido.remito,
    categoria: leido.categoria || anterior?.categoria || null,
    transportista: leido.transportista || anterior?.transportista || null,
    salida: salidaCon(leido.salida, anterior?.salida),
    segundaSalida: salidaCon(leido.segundaSalida, anterior?.segundaSalida),
    facturaDocEntries: anterior?.facturaDocEntries || [],
    enlace: enlace || (leido.categoria === 'B' ? 'no_aplica' : 'pendiente'),
  };
  /** @type {any[]} */
  const cambios = [];
  for (const cual of /** @type {const} */ (['salida', 'segundaSalida'])) {
    const antes = anterior?.[cual];
    if (!antes) continue;
    for (const c of CAMPOS) {
      const despues = doc[cual]?.[c] ?? null;
      if ((antes[c] ?? null) === despues) continue;
      const campo = cual === 'salida' ? c : `segundaSalida.${c}`;
      cambios.push({ campo, antes: antes[c] ?? null, despues, detectadoEl: ahora });
    }
  }
  return {
    ...doc,
    historial: [...(anterior?.historial || []), ...cambios].slice(-MAX_HISTORIAL),
  };
}

/** @param {unknown} texto @returns {Record<string, any>} */
function leerJson(texto) {
  return typeof texto === 'string' ? JSON.parse(texto) : {};
}

/**
 * @param {DepositoDeps} deps
 * @returns {Promise<{leidos: number, cambiados: number, faltan: number, enlazados: number,
 *   pedidosEscritos: number, sinEnlace: number, ultimoCambioEl: string | null, errores: string[], avisos: Aviso[]}>}
 */
export async function sincronizarDeposito(deps) {
  const { fbDb } = deps;
  const log = deps.log || (() => {});
  const ahora = (deps.now || (() => new Date()))();
  const ahoraMs = ahora.getTime();
  const ahoraIso = ahora.toISOString();
  /** @type {string[]} */
  const errores = [];

  const { remitos, avisos } = await deps.leerPlanilla();
  if (!remitos.size) throw new Error('la planilla vino sin remitos');

  const indiceRef = fbDb.doc(INDICE);
  const indice = (await indiceRef.get()).data() || {};
  /** @type {Record<string, string>} */
  const huellas = leerJson(indice.huellas);
  /** @type {Record<string, Pendiente>} */
  const pendientes = leerJson(indice.pendientes);

  const nuevos = [...remitos.values()]
    .filter((r) => huella(r) !== huellas[r.remito])
    .filter((r) => r.remito in huellas || esReciente(r, ahoraMs))
    .sort((a, b) => Number(b.remito) - Number(a.remito));
  const lote = nuevos.slice(0, POR_CORRIDA);

  // 1. Guardar el estado de los que cambiaron.
  /** @type {Map<string, any>} */
  const docs = new Map();
  /** @type {Map<string, any>} */
  const guardados = new Map();
  await deADiez(lote, async (r) => {
    guardados.set(r.remito, (await fbDb.collection(REMITOS).doc(r.remito).get()).data());
    docs.set(r.remito, mezclar(guardados.get(r.remito), r, ahoraIso));
  });
  const vuelven = lote.filter(({ remito }) => {
    const antes = guardados.get(remito);
    return ['salida', 'segundaSalida'].some(
      (c) =>
        antes?.[c] &&
        !estaPendiente({ remito, salida: antes[c], segundaSalida: null }) &&
        estaPendiente({ remito, salida: docs.get(remito)[c], segundaSalida: null })
    );
  });
  if (vuelven.length > MAX_VUELTAS) {
    throw new Error(`${vuelven.length} remitos perdieron su fecha de salida: revisar la planilla`);
  }
  await deADiez(lote, async (r) => {
    const doc = docs.get(r.remito);
    // Firestore no conserva el orden de los campos: comparar por contenido.
    if (!isDeepStrictEqual(doc, guardados.get(r.remito))) {
      await fbDb.collection(REMITOS).doc(r.remito).set(doc);
    }
    huellas[r.remito] = huella(r);
    if (doc.enlace !== 'ok' && doc.enlace !== 'no_aplica' && !pendientes[r.remito]) {
      pendientes[r.remito] = { desde: ahoraMs, proximo: 0 };
    }
  });

  // 2. Buscar la factura de los que no la tienen.
  // Primero los nunca intentados; después, el que hace más que espera. Así los
  // que no son de la app no tapan a los demás.
  const porEnlazar = Object.keys(pendientes)
    .filter((r) => pendientes[r].proximo <= ahoraMs)
    .sort((a, b) => pendientes[a].proximo - pendientes[b].proximo || Number(b) - Number(a))
    .slice(0, POR_CORRIDA);
  await deADiez(
    porEnlazar.filter((r) => !docs.has(r)),
    async (r) => {
      docs.set(r, (await fbDb.collection(REMITOS).doc(r).get()).data());
    }
  );
  const sinFactura = porEnlazar.filter((r) => !docs.get(r)?.facturaDocEntries?.length);
  let sapOk = true;
  if (sinFactura.length) {
    try {
      const session = deps.sesion
        ? await deps.sesion.tomar(deps)
        : await sapLogin(/** @type {any} */ (deps));
      let bien = false;
      try {
        for (const [r, facturas] of await buscarFacturas(session, deps, sinFactura)) {
          docs.set(r, { ...docs.get(r), facturaDocEntries: facturas });
          await fbDb.collection(REMITOS).doc(r).update({ facturaDocEntries: facturas });
        }
        bien = true;
      } finally {
        if (deps.sesion) await deps.sesion.devolver(session, bien, deps);
        else await sapLogout(session, /** @type {any} */ (deps));
      }
    } catch (e) {
      sapOk = false;
      errores.push(String(e));
    }
  }

  // 3. Actualizar los pedidos de esas facturas.
  const facturas = [...docs.values()].flatMap((d) => d?.facturaDocEntries || []);
  const pedidos = await conFacturas(
    fbDb,
    'pedidos',
    'sapLinkage.appliedInvoiceDocEntries',
    facturas
  );
  /** @param {any} p @returns {number[]} */
  const facturasDe = (p) => (p.sapLinkage?.appliedInvoiceDocEntries || []).map(Number);
  const enPedidos = [...pedidos.values()].flatMap(facturasDe);
  // Un pedido junta todos sus remitos, no solo los que cambiaron hoy.
  const remitosDePedidos = [
    ...(await conFacturas(fbDb, REMITOS, 'facturaDocEntries', enPedidos)).values(),
  ];
  let pedidosEscritos = 0;
  await deADiez([...pedidos], async ([id, p]) => {
    const propias = facturasDe(p);
    const suyos = remitosDePedidos.filter((r) =>
      r.facturaDocEntries.some((/** @type {number} */ f) => propias.includes(f))
    );
    const resumen = resumenPedido(suyos);
    if (isDeepStrictEqual(resumen, p.depositoNur)) return;
    try {
      await fbDb.collection('pedidos').doc(id).update({ depositoNur: resumen });
      pedidosEscritos++;
    } catch (e) {
      // Sin huella, la próxima vuelta lo toma como cambiado y reintenta.
      for (const r of suyos) if (r.remito in huellas) huellas[r.remito] = '';
      errores.push(`pedido sin actualizar: ${/** @type {any} */ (e)?.code || String(e)}`);
      log('[deposito-nur] pedido sin actualizar', { pedidoId: id });
    }
  });

  // 4. Qué enlaces quedan para después.
  const enlazadas = new Set(enPedidos);
  let enlazados = 0;
  await deADiez(porEnlazar, async (r) => {
    const doc = docs.get(r);
    const tieneFactura = doc?.facturaDocEntries?.length > 0;
    if (!tieneFactura && !sapOk) return; // no cuenta como intento
    const { desde } = pendientes[r];
    const ok =
      tieneFactura && doc.facturaDocEntries.some((/** @type {number} */ f) => enlazadas.has(f));
    const vencido = ahoraMs - desde >= DIAS_REINTENTO * DIA_MS;
    let enlace = '';
    if (ok) enlace = 'ok';
    else if (vencido) enlace = tieneFactura ? 'sin_pedido' : 'sin_factura';
    if (enlace && enlace !== doc?.enlace) {
      await fbDb.collection(REMITOS).doc(r).update({ enlace });
      if (ok) enlazados++;
    }
    if (vencido) {
      delete pendientes[r];
      return;
    }
    // Una factura puede tener varios pedidos y cada uno la recibe a su tiempo:
    // el enlazado se vuelve a mirar, con menos frecuencia.
    let espera = ok ? HORA_MS : 0;
    if (ahoraMs - desde >= DIA_MS) espera = DIA_MS;
    pendientes[r] = { desde, proximo: ahoraMs + espera, ...(ok && { ok }) };
  });

  const nuevo = {
    huellas: JSON.stringify(huellas),
    pendientes: JSON.stringify(pendientes),
    ultimoCambioEl: lote.length ? ahoraIso : (indice.ultimoCambioEl ?? null),
  };
  if (nuevo.huellas !== indice.huellas || nuevo.pendientes !== indice.pendientes) {
    await indiceRef.set(nuevo);
  }
  return {
    leidos: remitos.size,
    cambiados: lote.length,
    faltan: nuevos.length - lote.length,
    enlazados,
    pedidosEscritos,
    sinEnlace: Object.values(pendientes).filter((p) => !p.ok).length,
    ultimoCambioEl: nuevo.ultimoCambioEl,
    errores,
    avisos,
  };
}
