// @ts-check
/**
 * Textos del Panel de Control en palabras comunes. Sin DOM ni red.
 *
 * Vive junto al panel (no en src/pure) para que viaje en su chunk y no sume
 * peso a la carga inicial de la app.
 */

/** @typedef {'green' | 'yellow' | 'red' | 'unknown'} Color */
/** @typedef {{clave: string, nombre: string, color: Color, texto: string, consejo?: string}} Fila */

/** @param {unknown} correo */
export function nombreDeCorreo(correo) {
  const partes = String(correo || '')
    .split('@')[0]
    .split(/[._-]+/)
    .filter(Boolean);
  if (!partes.length) return 'Alguien';
  return partes.map((p) => p[0].toUpperCase() + p.slice(1).toLowerCase()).join(' ');
}

/**
 * Qué hizo la persona. `{de}`, `{a}` y `{en}` se completan con el nombre del
 * cliente (o de lo que se tocó) y desaparecen si no se conoce.
 * @type {Readonly<Record<string, string>>}
 */
const ACCIONES = Object.freeze({
  backorder_carga: 'decidió qué hacer con el backorder{de}',
  enviar_borrador_a_lista_espera: 'mandó a la lista de espera un borrador{de}',
  volver_a_lista_espera: 'devolvió a la lista de espera un pedido{de}',
  volver_a_borrador: 'volvió a borrador un pedido{de}',
  cancelar_borrador_pedido: 'canceló un borrador{de}',
  eliminar_pendiente: 'eliminó un pedido pendiente{de}',
  eliminar_pendiente_fail: 'no pudo eliminar un pedido pendiente{de}',
  revertir_a_pendiente: 'volvió a pendiente un pedido{de}',
  revertir_a_pendiente_fail: 'no pudo volver a pendiente un pedido{de}',
  pedido_delete_root: 'eliminó un pedido{de}',
  pedido_line_delete: 'quitó un producto de un pedido{de}',
  sap_sq_cancelled: 'canceló en SAP la oferta de un pedido{de}',
  manual_backorder_create: 'cargó un backorder a mano{de}',
  asig_destildada_a_bo: 'pasó a backorder unidades asignadas{de}',
  unificar_orden: 'unió pedidos de la lista de espera{de}',
  waitlist_unificar_v42: 'unió pedidos de la lista de espera{de}',
  cpst_create: 'cargó un pedido en la lista de espera{de}',
  cpst_cancel_asig_cliente_rechazo: 'liberó unidades que el cliente rechazó{de}',
  cpst_delete_solo_borrador: 'eliminó un borrador de la lista de espera{de}',
  cpst_item_removed_release: 'quitó un producto de la lista de espera{de}',
  marcar_cargado_manual_sap: 'marcó un pedido como cargado a mano en SAP',
  lote_transferido_sap: 'pasó un grupo de pedidos a SAP',
  revertir_transferencia_sap: 'deshizo el pase de un pedido a SAP',
  visit_quick_create: 'cargó una visita{a}',
  contacto_resultado: 'cargó el resultado de una visita',
  eliminar_visita: 'eliminó una visita',
  dtw_export: 'descargó los pedidos para SAP',
  export_backorders_graficos_xlsx: 'descargó el Excel de backorders',
  export_camps_graficos_xlsx: 'descargó el Excel de campañas',
  actualizar_targets: 'cambió los objetivos{de}',
  temporal_price_set: 'puso un precio temporal{a}',
  temporal_price_delete: 'quitó el precio temporal{a}',
  remove_sku_campaign: 'quitó un producto de una campaña',
  finalizar_campaña: 'finalizó la campaña{en}',
  eliminar_campaña: 'eliminó la campaña{en}',
  sap_config_update: 'cambió la configuración de SAP',
  sap_integration_apply: 'actualizó los códigos de SAP',
  sap_catalog_sync: 'actualizó el catálogo desde SAP',
  sap_stock_sync: 'actualizó el stock desde SAP',
  bulk_assign_approver: 'cambió quién aprueba',
  eliminar_usuario: 'eliminó un usuario',
  backup_mensual_run: 'hizo el respaldo mensual',
  backup_mensual_borrar_fotos: 'borró las fotos del respaldo mensual',
  PURGE_TOTAL_HISTORIAL: 'borró todo el historial',
});

/** Acciones cuyo nombre guardado es un código interno, no un cliente. */
const SIN_NOMBRE = new Set(['pedido_line_delete']);

/** @type {Readonly<Record<string, string>>} */
const LUGARES = Object.freeze({
  pedidos: 'un pedido',
  revision_waitlist: 'la lista de espera',
  visits: 'una visita',
  client_master: 'la ficha de un cliente',
});

/** @param {any} op @param {Record<string, string>} clientes */
function describir(op, clientes) {
  if (op.action) {
    const plantilla = ACCIONES[op.action];
    if (!plantilla) return { texto: String(op.action).replace(/_/g, ' '), problema: false };
    const nombre = SIN_NOMBRE.has(op.action) ? '' : String(op.entityName || '').trim();
    const orden = /^orden\s+(\d+)$/i.exec(nombre);
    const de = orden ? ` de la orden ${orden[1]}` : ` de ${nombre}`;
    const texto = plantilla
      .replace('{de}', nombre ? de : '')
      .replace('{a}', nombre ? ` a ${nombre}` : '')
      .replace('{en}', nombre ? ` ${nombre}` : '');
    return { texto, problema: /_fail$/.test(op.action) };
  }
  if (op.type === 'commit_pedido_memory') {
    const cliente = clientes[op.pedidoId];
    return { texto: `confirmó un pedido${cliente ? ` de ${cliente}` : ''}`, problema: false };
  }
  if (op.type === 'commit_pedido_rejected') {
    // No es una falla: la app frena para preguntar por lo que ya está en backorder.
    if (op.errorCode === 'BO_DECISION_REQUIRED') {
      return {
        texto: 'tuvo que decidir sobre el backorder antes de confirmar un pedido',
        problema: false,
      };
    }
    const motivo = String(op.errMessage || '').trim();
    return { texto: `no pudo confirmar un pedido${motivo ? `: ${motivo}` : ''}`, problema: true };
  }
  if (op.type === 'client_write_failed') {
    const motivo =
      op.errCode === 'permission-denied' ? 'no tiene permiso' : 'falló la conexión o el guardado';
    return {
      texto: `no pudo guardar un cambio en ${LUGARES[op.collection] || 'la app'}: ${motivo}`,
      problema: true,
    };
  }
  return null; // procesos automáticos y mediciones
}

/** @param {any} t */
function aMs(t) {
  if (t && typeof t.toDate === 'function') return t.toDate().getTime();
  return Date.parse(String(t || ''));
}

/**
 * Lo que hicieron las personas, de lo más nuevo a lo más viejo. Lo repetido
 * por la misma persona en 5 minutos va en una sola fila.
 * @param {any} ops
 * @param {Record<string, string>} [clientes] nombre del cliente por id de pedido
 * @param {string} [miCorreo] quien mira el panel: sus acciones dicen "Vos"
 */
export function actividadDeLaGente(ops, clientes = {}, miCorreo = '') {
  /** @type {{ms: number, dia: string, hora: string, quien: string, texto: string, problema: boolean, veces: number}[]} */
  const filas = [];
  const orden = (Array.isArray(ops) ? ops : [])
    .map((op) => ({ op: op || {}, ms: aMs(op?.timestamp) }))
    .filter((x) => Number.isFinite(x.ms))
    .sort((a, b) => b.ms - a.ms);
  for (const { op, ms } of orden) {
    const d = describir(op, clientes);
    if (!d) continue;
    const mio = miCorreo && String(op.userEmail).toLowerCase() === miCorreo.toLowerCase();
    const quien = mio ? 'Vos:' : nombreDeCorreo(op.userEmail);
    const igual = filas.find(
      (f) => f.quien === quien && f.texto === d.texto && f.ms - ms <= 5 * 60000
    );
    if (igual && d.problema) {
      igual.veces++;
      continue;
    }
    // Argentina es UTC-3 todo el año.
    const art = new Date(ms - 3 * 3600 * 1000).toISOString();
    filas.push({
      ms,
      dia: `${art.slice(8, 10)}/${art.slice(5, 7)}`,
      hora: art.slice(11, 16),
      quien,
      ...d,
      veces: 1,
    });
  }
  return filas;
}

/** @param {number} min */
function haceCuanto(min) {
  if (min < 1) return 'recién';
  if (min < 60) return `hace ${Math.round(min)} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `hace ${h} ${h === 1 ? 'hora' : 'horas'}`;
  return `hace ${Math.round(h / 24)} días`;
}

/**
 * @param {{
 *   ahoraMs: number, sap?: any, stockIso?: unknown, errores?: any, facturasIso?: unknown,
 *   sincronizaciones?: {total: number, conProblemas: string[]} | null,
 *   tareasFallando?: string[],
 * }} datos
 * @returns {Fila[]}
 */
export function filasDelSistema({
  ahoraMs,
  sap,
  stockIso,
  errores,
  facturasIso,
  sincronizaciones,
  tareasFallando = [],
}) {
  const edad = (/** @type {any} */ t) => {
    const ms = aMs(t);
    return Number.isFinite(ms) ? Math.max(0, (ahoraMs - ms) / 60000) : null;
  };
  /** @param {string} clave @param {string} nombre @returns {Fila} */
  const sinDato = (clave, nombre) => ({ clave, nombre, color: 'unknown', texto: 'Sin datos' });
  /**
   * @param {string} clave @param {string} nombre @param {unknown} t
   * @param {number} bien @param {number} regular @param {string} verbo @param {string} consejo
   * @returns {Fila}
   */
  const porEdad = (clave, nombre, t, bien, regular, verbo, consejo) => {
    const min = edad(t);
    if (min == null) return sinDato(clave, nombre);
    const color = min <= bien ? 'green' : min <= regular ? 'yellow' : 'red';
    const fila = { clave, nombre, color, texto: `${verbo} ${haceCuanto(min)}` };
    return /** @type {Fila} */ (color === 'green' ? fila : { ...fila, consejo });
  };

  return [
    filaSap(sap, edad(sap?.lastCheckAt)) || sinDato('sap', 'SAP'),
    porEdad(
      'stock',
      'Stock',
      stockIso,
      30,
      120,
      'Actualizado',
      'Los vendedores pueden estar viendo unidades que ya no hay.'
    ),
    porEdad(
      'facturas',
      'Facturas en los pedidos',
      facturasIso,
      30,
      60,
      'Revisadas',
      'Los pedidos ya facturados pueden seguir apareciendo como abiertos.'
    ),
    filaErrores(errores) || sinDato('errores', 'Errores en la app'),
    filaSincronizaciones(sincronizaciones) || sinDato('sincronizaciones', 'Sincronizaciones'),
    // Solo aparece cuando falla: si anda bien no aporta nada.
    ...(tareasFallando.length
      ? [
          /** @type {Fila} */ ({
            clave: 'tareas',
            nombre: 'Tareas programadas',
            color: 'red',
            texto: `Falló: ${tareasFallando.join(', ')}`,
            consejo: 'El enlace a cada una está en el detalle técnico.',
          }),
        ]
      : []),
  ];
}

/** @param {any} sap @param {number | null} min @returns {Fila | null} */
function filaSap(sap, min) {
  if (!sap || min == null) return null;
  const base = { clave: 'sap', nombre: 'SAP' };
  if (min > 30) {
    return {
      ...base,
      color: 'yellow',
      texto: `Sin controlar desde ${haceCuanto(min)}`,
      consejo: 'El control automático no está corriendo; no se sabe si SAP responde.',
    };
  }
  if (sap.status === 'ok') {
    if (Number(sap.latencyMs) < 3000) return { ...base, color: 'green', texto: 'Responde bien' };
    return {
      ...base,
      color: 'yellow',
      texto: 'Responde lento',
      consejo: 'Los pedidos pueden tardar más en pasar a SAP.',
    };
  }
  const varias = Number(sap.consecutiveFailures) > 1;
  return {
    ...base,
    color: varias ? 'red' : 'yellow',
    texto: varias ? 'No responde' : 'Falló el último control',
    consejo: varias
      ? 'Los pedidos no pasan a SAP hasta que vuelva. Avisá a Sistemas.'
      : 'Puede ser un corte corto; se vuelve a controlar solo en unos minutos.',
  };
}

/** @param {any} errores @returns {Fila | null} */
function filaErrores(errores) {
  if (!errores) return null;
  const base = { clave: 'errores', nombre: 'Errores en la app' };
  if (errores.status !== 'ok') {
    return {
      ...base,
      color: 'yellow',
      texto: 'No se pudieron consultar',
      consejo: 'No se sabe si hay errores hasta que el control vuelva a andar.',
    };
  }
  const n = Number(errores.totalUnresolved) || 0;
  if (!n) return { ...base, color: 'green', texto: 'Ninguno sin resolver' };
  const nivel = errores.byLevel || {};
  const graves = (Number(nivel.error) || 0) + (Number(nivel.fatal) || 0);
  return {
    ...base,
    color: graves > 5 ? 'red' : graves ? 'yellow' : 'green',
    texto: `${n} sin resolver`,
    ...(graves
      ? { consejo: 'A alguien le falló algo en la app. La lista está en el detalle técnico.' }
      : {}),
  };
}

/** @param {{total: number, conProblemas: string[]} | null | undefined} s @returns {Fila | null} */
function filaSincronizaciones(s) {
  if (!s) return null;
  const base = { clave: 'sincronizaciones', nombre: 'Sincronizaciones' };
  if (!s.conProblemas.length) {
    return { ...base, color: 'green', texto: `Las ${s.total} sin fallas` };
  }
  return {
    ...base,
    color: 'red',
    texto: `Con problemas: ${s.conProblemas.join(', ')}`,
    consejo: 'El motivo está en la tabla de sincronizaciones, más abajo.',
  };
}

/** @param {Fila[]} filas @returns {{color: Color, texto: string}} */
export function estadoGeneral(filas) {
  const malas = filas.filter((f) => f.color === 'red' || f.color === 'yellow');
  if (malas.length) {
    return {
      color: malas.some((f) => f.color === 'red') ? 'red' : 'yellow',
      texto: `Hay ${malas.length} ${malas.length === 1 ? 'cosa' : 'cosas'} para revisar`,
    };
  }
  const faltan = filas.filter((f) => f.color === 'unknown').length;
  if (faltan === filas.length) return { color: 'unknown', texto: 'Todavía no llegaron los datos' };
  if (faltan) {
    return {
      color: 'unknown',
      texto: `Bien, pero ${faltan === 1 ? 'falta 1 dato' : `faltan ${faltan} datos`}`,
    };
  }
  return { color: 'green', texto: 'Todo funciona bien' };
}

/** Mismo plazo que usa el servidor para reservar stock (pedido-snapshot-core). */
const DIAS_BACKORDER = 90;

/**
 * Pedidos abiertos, cada uno en un solo grupo, y el backorder que generan.
 * @param {any} pedidos
 * @param {number} ahoraMs
 */
export function resumenPedidos(pedidos, ahoraMs) {
  const r = {
    abiertos: 0,
    sinConfirmar: 0,
    porEntregar: 0,
    esperando: 0,
    soloVencido: 0,
    sinNada: 0,
    /** @type {string[]} */
    repetidos: [],
  };
  const vigente = { unidades: 0, clientes: new Set(), productos: new Set() };
  const vencido = { unidades: 0, clientes: new Set(), pedidos: 0 };
  for (const p of Array.isArray(pedidos) ? pedidos : []) {
    if (!p || p.closedAt) continue;
    r.abiertos++;
    // Sin fecha cuenta como vigente, igual que en el servidor.
    const vencio = ahoraMs - aMs(p.createdAt) > DIAS_BACKORDER * 864e5;
    let espera = false;
    let entrega = false;
    /** @type {Map<string, Set<string>>} */
    const estados = new Map();
    for (const l of p.lines || []) {
      const abierto = Number(l?.qtyOpen ?? l?.qty) || 0;
      if (abierto <= 0) continue;
      const producto = String(l.code || '').toUpperCase();
      estados.set(producto, (estados.get(producto) || new Set()).add(l.state));
      if (l.state !== 'BO') {
        entrega = true;
        continue;
      }
      espera = true;
      const grupo = vencio ? vencido : vigente;
      grupo.unidades += abierto;
      grupo.clientes.add(p.clientCardCode);
      if (!vencio) vigente.productos.add(producto);
    }
    if (espera && vencio) vencido.pedidos++;
    if (p.stage === 'pending') r.sinConfirmar++;
    else if (entrega) r.porEntregar++;
    else if (!espera) r.sinNada++;
    else if (vencio) r.soloVencido++;
    else r.esperando++;
    const doble = [...estados.values()].some((e) => e.has('confirmed') && e.has('BO'));
    if (doble && p.transferidoSAP) r.repetidos.push(String(p.orderNumber || p._fsId || '?'));
  }
  return {
    ...r,
    backorder: {
      unidades: vigente.unidades,
      clientes: vigente.clientes.size,
      productos: vigente.productos.size,
    },
    vencido: {
      unidades: vencido.unidades,
      clientes: vencido.clientes.size,
      pedidos: vencido.pedidos,
    },
  };
}
