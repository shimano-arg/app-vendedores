// @ts-check
/**
 * Pedidos recomendados: corrida de cada noche.
 *
 * Calcula, guarda el pedido vigente de cada cliente y deja la copia del día en
 * el historial. Los textos de la IA van al final: si fallan, el pedido ya quedó
 * guardado con su texto fijo. No escribe en SAP ni reserva stock.
 *
 * Corre aunque la pantalla esté apagada, para poder controlarla antes de
 * mostrarla. Se frena con `pausado: true` en app_config/recomendados_config.
 */
import { calcularRecomendados, diasEntre, normalizarConfig, TIPOS } from './recomendados-core.js';
import { leerDatos } from './recomendados-datos.js';
import { huellaTexto, textoFijo, validarTexto } from './recomendados-textos-core.js';

/** @typedef {import('./recomendados-core.js').Pedido} Pedido */
/** @typedef {import('./recomendados-core.js').Parte} Parte */
/** @typedef {typeof TIPOS[number]} Tipo */

export const COLECCION = 'pedidos_recomendados';
export const DIAS_VIGENCIA = 3;
const POR_LOTE = 400;
const SIMULTANEOS = 4;
const FALLAS_SEGUIDAS = 5;

/** Esquema de la tabla del historial, una fila por pedido y día. */
export const ESQUEMA_HISTORIAL = [
  { name: 'fecha', type: 'DATE', mode: 'REQUIRED' },
  { name: 'rec_id', type: 'STRING', mode: 'REQUIRED' },
  { name: 'card_code', type: 'STRING', mode: 'REQUIRED' },
  { name: 'vendedor', type: 'STRING' },
  { name: 'tipo', type: 'STRING' },
  { name: 'cliente_nuevo', type: 'BOOLEAN' },
  { name: 'total', type: 'FLOAT' },
  { name: 'tope', type: 'FLOAT' },
  { name: 'vecinos', type: 'INTEGER' },
  { name: 'radio_km', type: 'FLOAT' },
  {
    name: 'lineas',
    type: 'RECORD',
    mode: 'REPEATED',
    fields: [
      { name: 'sku', type: 'STRING' },
      { name: 'cantidad', type: 'FLOAT' },
      { name: 'precio', type: 'FLOAT' },
      { name: 'importe', type: 'FLOAT' },
      { name: 'puntaje', type: 'FLOAT' },
      { name: 'recompra', type: 'FLOAT' },
      { name: 'vecinos', type: 'FLOAT' },
      { name: 'temporada', type: 'FLOAT' },
      { name: 'rotacion', type: 'FLOAT' },
    ],
  },
];

/** Sirve también como identificador único al pasar el pedido a la espera. */
export function idRecomendacion(
  /** @type {string} */ cardCode,
  /** @type {string} */ fecha,
  /** @type {Tipo} */ tipo
) {
  return `rec-${fecha.replace(/-/g, '')}-${cardCode.replace(/[^A-Za-z0-9_-]/g, '_')}-${tipo}`;
}

/** @param {Pedido[]} pedidos @param {string} fecha */
export function filasHistorial(pedidos, fecha) {
  return pedidos.flatMap((p) =>
    TIPOS.flatMap((tipo) => {
      const parte = p[tipo];
      if (!parte) return [];
      return {
        fecha,
        rec_id: idRecomendacion(p.cardCode, fecha, tipo),
        card_code: p.cardCode,
        vendedor: p.vendedor,
        tipo,
        cliente_nuevo: p.clienteNuevo,
        total: parte.total,
        tope: p.tope,
        vecinos: p.vecinos,
        radio_km: p.radioKm,
        lineas: parte.lineas.map((l) => ({
          sku: l.sku,
          cantidad: l.cantidad,
          precio: l.precio,
          importe: l.importe,
          puntaje: l.puntaje,
          ...l.razones,
        })),
      };
    })
  );
}

/**
 * Una caída brusca suele ser una fuente incompleta: conviene dejar lo de ayer.
 * Si lo guardado ya venció no hay nada que proteger.
 * @param {number} nuevos
 * @param {any[]} previos
 * @param {string} hoy
 */
export function controlarCantidad(nuevos, previos, hoy) {
  if (nuevos === 0) throw new Error('recomendados: no salió ningún pedido');
  const vigentes = previos.filter((p) => diasEntre(String(p.fecha), hoy) <= DIAS_VIGENCIA).length;
  if (nuevos < vigentes / 2) {
    throw new Error(`recomendados: salieron ${nuevos} pedidos y había ${vigentes}; no se guardó`);
  }
}

/**
 * @param {any} db
 * @param {{ id: string, data?: any }[]} cambios sin `data` se borra
 */
async function guardar(db, cambios) {
  const col = db.collection(COLECCION);
  for (let i = 0; i < cambios.length; i += POR_LOTE) {
    const lote = db.batch();
    for (const c of cambios.slice(i, i + POR_LOTE)) {
      if (c.data) lote.set(col.doc(c.id), c.data);
      else lote.delete(col.doc(c.id));
    }
    await lote.commit();
  }
}

/**
 * @param {{ db: any, pendientes: any[], limiteMs: number,
 *   now: () => number, redactar: (lineas: any[]) => Promise<any> }} x
 */
async function redactarTextos({ db, pendientes, limiteMs, now, redactar }) {
  const cuenta = { escritos: 0, descartados: 0, fallidos: 0 };
  const cola = [...pendientes];
  let seguidas = 0;
  const trabajar = async () => {
    while (cola.length > 0 && seguidas < FALLAS_SEGUIDAS && now() < limiteMs) {
      const p = cola.shift();
      try {
        // Si lo que escribió no pasa el control, una segunda oportunidad.
        const texto =
          validarTexto(await redactar(p.lineas), p.lineas) ||
          validarTexto(await redactar(p.lineas), p.lineas);
        seguidas = 0;
        if (!texto) {
          cuenta.descartados++;
          continue;
        }
        await db
          .collection(COLECCION)
          .doc(p.cardCode)
          .update({ [`${p.tipo}.texto`]: texto, [`${p.tipo}.textoOrigen`]: 'ia' });
        cuenta.escritos++;
      } catch {
        seguidas++;
        cuenta.fallidos++;
      }
    }
  };
  await Promise.all(Array.from({ length: SIMULTANEOS }, trabajar));
  return cuenta;
}

/**
 * @param {{
 *   db: any, bq: any,
 *   guardarHistorial: (fecha: string, filas: any[]) => Promise<void>,
 *   redactar: (lineas: any[]) => Promise<any>,
 *   now?: () => number, maximoMs?: number,
 *   log?: (msg: string, extra?: any) => void,
 *   leer?: typeof leerDatos,
 * }} deps
 * @returns {Promise<import('./sync-status-core.js').ResultadoSync>}
 */
export async function correrRecomendados(deps) {
  const { db, bq } = deps;
  const now = deps.now || Date.now;
  const log = deps.log || (() => {});
  const inicio = now();
  const ajustes = (await db.doc('app_config/recomendados_config').get()).data() || {};
  if (ajustes.pausado === true) return { detalle: 'en pausa' };

  const { datos, config } = await (deps.leer || leerDatos)({ db, bq, ahora: inicio });
  const { pedidos, resumen } = calcularRecomendados(datos, normalizarConfig(config));
  const previos = new Map(
    (await db.collection(COLECCION).get()).docs.map((/** @type {any} */ d) => [d.id, d.data()])
  );
  controlarCantidad(pedidos.length, [...previos.values()], datos.hoy);

  const enviadoHoy = (/** @type {string} */ cc, /** @type {Tipo} */ tipo) => {
    const x = previos.get(cc)?.[tipo];
    return x?.enviado && x.recId === idRecomendacion(cc, datos.hoy, tipo) ? x : null;
  };
  const preparar = (/** @type {Pedido} */ p, /** @type {Tipo} */ tipo) => {
    // Repetir la corrida en el día no borra lo que ya se envió.
    const enviado = enviadoHoy(p.cardCode, tipo);
    const parte = p[tipo];
    if (enviado || !parte) return enviado;
    const huella = huellaTexto(parte.lineas);
    const previo = previos.get(p.cardCode)?.[tipo];
    const sirve = previo?.textoOrigen === 'ia' && previo.textoHuella === huella;
    return {
      ...parte,
      recId: idRecomendacion(p.cardCode, datos.hoy, tipo),
      texto: sirve ? previo.texto : textoFijo(parte.lineas),
      textoOrigen: sirve ? 'ia' : 'fijo',
      textoHuella: huella,
    };
  };
  const docs = pedidos.map((p) => {
    const { vendedor, ...resto } = p;
    return {
      ...resto,
      assignedVendor: vendedor,
      fecha: datos.hoy,
      calculadoAt: new Date(inicio).toISOString(),
      historial: preparar(p, 'historial'),
      zona: preparar(p, 'zona'),
    };
  });
  const vigentes = new Set([
    ...docs.map((d) => d.cardCode),
    ...[...previos.keys()].filter((id) => TIPOS.some((t) => enviadoHoy(id, t))),
  ]);
  await guardar(db, [
    ...docs.map((d) => ({ id: d.cardCode, data: d })),
    ...[...previos.keys()].filter((id) => !vigentes.has(id)).map((id) => ({ id })),
  ]);

  let errores = 0;
  try {
    await deps.guardarHistorial(datos.hoy, filasHistorial(pedidos, datos.hoy));
  } catch (e) {
    errores++;
    log('[recomendados] no se guardó el historial', { error: /** @type {any} */ (e)?.message });
  }

  const textos = await redactarTextos({
    db,
    pendientes: docs.flatMap((d) =>
      TIPOS.filter((t) => d[t]?.textoOrigen === 'fijo' && !d[t].enviado).map((tipo) => ({
        cardCode: d.cardCode,
        tipo,
        lineas: d[tipo].lineas,
      }))
    ),
    limiteMs: inicio + (deps.maximoMs ?? 360000),
    now,
    redactar: deps.redactar,
  });
  log('[recomendados] corrida', { ...resumen, textos, errores });
  const aviso = textos.fallidos > 0 ? '; la IA no respondió en algunos' : '';
  return {
    errores,
    detalle: `${resumen.historial} de historial y ${resumen.zona} de zona para ${resumen.clientes} clientes${aviso}`,
  };
}
