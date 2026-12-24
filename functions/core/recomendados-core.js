// @ts-check
/**
 * Pedidos recomendados: cálculo del pedido sugerido por cliente.
 *
 * Función pura: recibe todo leído y no toca red, reloj ni base. La fórmula es
 * determinística: las mismas entradas, en cualquier orden, dan lo mismo.
 *
 * Puntaje (0 a 100) = recompra + vecinos + temporada + rotación, cada razón de
 * 0 a 1 multiplicada por su peso. Pesos, umbrales y calendario salen de la
 * configuración; CONFIG_DEFECTO se usa si falta o está rota.
 *
 * Cada cliente tiene hasta dos pedidos, que nunca comparten artículos:
 * `historial` (lo que ya compró y le toca reponer) y `zona` (lo que llevan las
 * casas cercanas y no compró).
 *
 * Solo recomienda: no reserva stock ni escribe en SAP.
 */

export const TIPOS = /** @type {const} */ (['historial', 'zona']);

/**
 * @typedef {{ nombre: string, patron: string, meses: number[] }} Temporada
 * @typedef {{
 *   pesos: { recompra: number, vecinos: number, temporada: number, rotacion: number },
 *   puntajeMinimo: number, minimoArs: number, maximoArs: number, minimoArticulos: number,
 *   topeStock: number, cicloReferencia: number, pesoReferencia: number,
 *   diasMismaCompra: number, confianza: number[], radiosKm: number[],
 *   vecinosObjetivo: number, vecinosMinimos: number, proporcionPlena: number,
 *   diasRotacion: number, controlLocalidadKm: number, maximoSuplentes: number,
 *   calendario: Temporada[],
 * }} Config
 * @typedef {{ desde: string, hasta: string, uds: number }} Compra
 * @typedef {{ lat: number, lng: number }} Punto
 * @typedef {{ cc: string, sku: string, fecha: string, doc: string|number, uds: number, ars: number, tipo: string }} Venta
 * @typedef {{ cardCode: string, nombre?: string, razonSocial?: string, localidad?: string, provincia?: string, vendedor?: string,
 *   lat?: number|null, lng?: number|null, precision?: string }} Cliente
 * @typedef {{ sku: string, desc: string, precio: number, libre: number }} Articulo
 * @typedef {{ localidad: string, provincia: string, lat: number, lng: number }} Centro
 * @typedef {{ sku: string, desc: string, cantidad: number, precio: number, importe: number, puntaje: number,
 *   razones: { recompra: number, vecinos: number, temporada: number, rotacion: number }, motivo: string }} Linea
 * @typedef {{ lineas: Linea[], suplentes: Linea[], total: number }} Parte
 * @typedef {{ cardCode: string, nombre: string, razonSocial: string, localidad: string, provincia: string, vendedor: string,
 *   clienteNuevo: boolean, total: number, tope: number, vecinos: number, radioKm: number|null,
 *   historial: Parte|null, zona: Parte|null }} Pedido
 */

/** @type {Config} */
export const CONFIG_DEFECTO = Object.freeze({
  pesos: Object.freeze({ recompra: 45, vecinos: 30, temporada: 10, rotacion: 15 }),
  puntajeMinimo: 20,
  minimoArs: 1000000,
  maximoArs: 5000000,
  minimoArticulos: 3,
  topeStock: 0.25,
  cicloReferencia: 45,
  pesoReferencia: 2,
  diasMismaCompra: 7,
  confianza: [0.6, 0.8, 1],
  radiosKm: [15, 25, 50, 100, 200],
  vecinosObjetivo: 5,
  vecinosMinimos: 2,
  proporcionPlena: 0.5,
  diasRotacion: 90,
  controlLocalidadKm: 60,
  maximoSuplentes: 10,
  calendario: [{ nombre: 'pejerrey', patron: 'PEJERREY', meses: [5, 6, 7, 8] }],
});

/**
 * Completa la configuración con los valores por defecto. Lo que no tiene la
 * forma esperada se ignora: un error de carga nunca rompe el cálculo.
 * @param {any} raw
 * @returns {Config}
 */
export function normalizarConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  /** @type {any} */
  const out = { ...CONFIG_DEFECTO, pesos: { ...CONFIG_DEFECTO.pesos } };
  const positivo = (/** @type {any} */ v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  for (const [k, v] of Object.entries(CONFIG_DEFECTO)) {
    if (typeof v === 'number' && positivo(r[k])) out[k] = r[k];
  }
  for (const k of Object.keys(CONFIG_DEFECTO.pesos)) {
    if (r.pesos && positivo(r.pesos[k])) out.pesos[k] = r.pesos[k];
  }
  for (const k of ['confianza', 'radiosKm']) {
    if (Array.isArray(r[k]) && r[k].length > 0 && r[k].every(positivo)) out[k] = [...r[k]];
  }
  if (Array.isArray(r.calendario)) {
    out.calendario = r.calendario.filter(
      (/** @type {any} */ t) =>
        t &&
        typeof t.nombre === 'string' &&
        typeof t.patron === 'string' &&
        t.patron.trim() !== '' &&
        Array.isArray(t.meses)
    );
  }
  if (out.maximoArs < out.minimoArs) out.maximoArs = out.minimoArs;
  return out;
}

/** Mayúsculas, sin acentos ni signos, para comparar nombres escritos a mano. */
export function normalizarTexto(/** @type {unknown} */ s) {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

/** Días entre dos fechas AAAA-MM-DD. */
export function diasEntre(/** @type {string} */ desde, /** @type {string} */ hasta) {
  return Math.round((Date.parse(hasta) - Date.parse(desde)) / 86400000);
}

/** @param {number[]} valores */
export function mediana(valores) {
  if (valores.length === 0) return 0;
  const v = [...valores].sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** Orden estable que no depende del idioma del servidor. */
function comparar(/** @type {string} */ a, /** @type {string} */ b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Un mismo pedido se suele facturar en varias entregas: las facturas separadas
 * por pocos días cuentan como una sola compra.
 * @param {{ fecha: string, uds: number }[]} filas
 * @param {number} [dias]
 * @returns {Compra[]}
 */
export function agruparCompras(filas, dias = CONFIG_DEFECTO.diasMismaCompra) {
  const orden = [...filas].sort((a, b) => comparar(a.fecha, b.fecha));
  /** @type {Compra[]} */
  const out = [];
  for (const f of orden) {
    const u = out[out.length - 1];
    if (u && diasEntre(u.hasta, f.fecha) <= dias) {
      u.hasta = f.fecha;
      u.uds += f.uds;
    } else {
      out.push({ desde: f.fecha, hasta: f.fecha, uds: f.uds });
    }
  }
  return out;
}

/** Promedio de días entre compras, o null con una sola. */
function cicloPropio(/** @type {Compra[]} */ compras) {
  const n = compras.length - 1;
  return n < 1 ? null : diasEntre(compras[0].desde, compras[n].desde) / n;
}

/**
 * Ciclo propio mezclado con la referencia: con poca historia manda la
 * referencia; a más compras, más pesa lo del cliente.
 * @param {Compra[]} compras
 * @param {Config} cfg
 */
export function cicloEstimado(compras, cfg) {
  const propio = cicloPropio(compras);
  if (propio === null) return cfg.cicloReferencia;
  const n = compras.length - 1;
  return (propio * n + cfg.cicloReferencia * cfg.pesoReferencia) / (n + cfg.pesoReferencia);
}

/**
 * @param {number} dias desde la última compra
 * @param {number} ciclo
 * @param {number} compras
 * @param {Config} cfg
 */
export function puntajeRecompra(dias, ciclo, compras, cfg) {
  if (ciclo <= 0 || compras < 1 || dias < ciclo) return 0;
  const confianza = cfg.confianza[Math.min(compras, cfg.confianza.length) - 1];
  return Math.min(1, 0.5 + 0.5 * (dias / ciclo - 1)) * confianza;
}

/**
 * @param {string} desc
 * @param {number} mes 1 a 12
 * @param {Config} cfg
 * @returns {{ estado: 'si'|'no'|'neutro', nombre: string }}
 */
export function estadoTemporada(desc, mes, cfg) {
  const d = normalizarTexto(desc);
  const t = cfg.calendario.filter((x) => d.includes(normalizarTexto(x.patron)));
  if (t.length === 0) return { estado: 'neutro', nombre: '' };
  const activa = t.find((x) => x.meses.includes(mes));
  return activa ? { estado: 'si', nombre: activa.nombre } : { estado: 'no', nombre: t[0].nombre };
}

/** Distancia en línea recta, en km. */
export function distanciaKm(/** @type {Punto} */ a, /** @type {Punto} */ b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

function claveLocalidad(/** @type {any} */ c) {
  const loc = normalizarTexto(c.localidad);
  return loc ? `${normalizarTexto(c.provincia)}|${loc}` : '';
}

/**
 * Ubicación utilizable de cada cliente. Si falta, es solo provincial o quedó
 * lejos de su localidad (dirección mal ubicada), usa el centro de la localidad.
 * @param {Cliente[]} clientes
 * @param {Centro[]} centros
 * @returns {Map<string, Punto|null>}
 */
export function resolverCoordenadas(clientes, centros, cfg = CONFIG_DEFECTO) {
  const porLocalidad = new Map(centros.map((c) => [claveLocalidad(c), { lat: c.lat, lng: c.lng }]));
  /** @type {Map<string, Punto|null>} */
  const out = new Map();
  for (const c of clientes) {
    const centro = porLocalidad.get(claveLocalidad(c)) || null;
    const propia =
      typeof c.lat === 'number' && typeof c.lng === 'number' && c.precision !== 'province'
        ? { lat: c.lat, lng: c.lng }
        : null;
    const lejos = propia && centro && distanciaKm(propia, centro) > cfg.controlLocalidadKm;
    out.set(c.cardCode, propia && !lejos ? propia : centro);
  }
  return out;
}

/**
 * Casas comparables: las de la misma localidad y, si son pocas, las de
 * alrededor, ampliando la distancia hasta juntar las necesarias.
 * @param {any} yo
 * @param {any[]} candidatos clientes que compraron, con `pos`
 * @param {Config} cfg
 * @returns {{ vecinos: string[], radioKm: number|null }} radioKm 0 = misma localidad
 */
export function elegirVecinos(yo, candidatos, cfg) {
  const loc = claveLocalidad(yo);
  const otros = candidatos
    .filter((c) => c.cardCode !== yo.cardCode)
    .map((c) => ({
      cc: c.cardCode,
      km:
        loc && claveLocalidad(c) === loc
          ? 0
          : yo.pos && c.pos
            ? Math.max(0.001, distanciaKm(yo.pos, c.pos))
            : Number.POSITIVE_INFINITY,
    }));
  /** @type {string[]} */
  let vecinos = [];
  /** @type {number|null} */
  let radioKm = null;
  for (const radio of [0, ...cfg.radiosKm]) {
    const v = otros.filter((o) => o.km <= radio).map((o) => o.cc);
    if (v.length > vecinos.length) {
      vecinos = v;
      radioKm = radio;
    }
    if (vecinos.length >= cfg.vecinosObjetivo) break;
  }
  return { vecinos: vecinos.sort(comparar), radioKm };
}

/** "3 semanas", "2 meses". */
export function textoPeriodo(/** @type {number} */ dias) {
  if (dias < 14) return dias === 1 ? '1 día' : `${Math.round(dias)} días`;
  if (dias < 56) return `${Math.round(dias / 7)} semanas`;
  return `${Math.round(dias / 30)} meses`;
}

/** @param {{ compras: Compra[], dias: number }} p */
function motivoRecompra({ compras, dias }) {
  const hace = textoPeriodo(dias);
  if (compras.length === 1) return `Lo compró hace ${hace} y no volvió a llevar`;
  if (compras.length === 2) return `Lo compró 2 veces y hace ${hace} que no lleva`;
  return `Lo compra cada ${textoPeriodo(cicloPropio(compras) || 0)} y hace ${hace} que no lleva`;
}

/** @param {number} n @param {number|null} radioKm @param {string} localidad */
function motivoVecinos(n, radioKm, localidad) {
  if (radioKm === 0) return `Lo llevan ${n} casas de ${localidad}`;
  if (radioKm !== null && radioKm <= 25) return `Lo llevan ${n} casas de la zona`;
  return `Lo llevan ${n} casas a menos de ${radioKm} km`;
}

/**
 * Suma de mayor a menor. Hasta el mínimo entra todo; después, solo lo que no
 * supera el tope. Lo que queda afuera son los suplentes, por si falta stock.
 * @template {{ importe: number }} T
 * @param {T[]} lineas ordenadas
 * @param {number} tope
 * @param {Config} cfg
 * @returns {{ lineas: T[], suplentes: T[], total: number }}
 */
export function armarPedido(lineas, tope, cfg) {
  /** @type {T[]} */
  const dentro = [];
  /** @type {T[]} */
  const suplentes = [];
  let total = 0;
  for (const l of lineas) {
    if (total < cfg.minimoArs || total + l.importe <= tope) {
      dentro.push(l);
      total += l.importe;
    } else if (suplentes.length < cfg.maximoSuplentes) {
      suplentes.push(l);
    }
  }
  // Uno o dos artículos grandes ya cubrieron el tope: se completa con los
  // suplentes más baratos en vez de perder el pedido por tener pocos.
  while (dentro.length < cfg.minimoArticulos && suplentes.length > 0) {
    let i = 0;
    for (let j = 1; j < suplentes.length; j++) {
      if (suplentes[j].importe < suplentes[i].importe) i = j;
    }
    const [l] = suplentes.splice(i, 1);
    dentro.push(l);
    total += l.importe;
  }
  return { lineas: dentro, suplentes, total };
}

/**
 * Compras netas de devoluciones por cliente y artículo, y factura mediana.
 * @param {Venta[]} ventas
 * @param {Config} cfg
 */
function resumirVentas(ventas, cfg) {
  /** @type {Map<string, Map<string, { filas: any[], neto: number }>>} */
  const crudo = new Map();
  /** @type {Map<string, Map<string, number>>} */
  const facturas = new Map();
  for (const v of ventas) {
    if (!v.cc || !v.sku) continue;
    let porSku = crudo.get(v.cc);
    if (!porSku) {
      porSku = new Map();
      crudo.set(v.cc, porSku);
    }
    let x = porSku.get(v.sku);
    if (!x) {
      x = { filas: [], neto: 0 };
      porSku.set(v.sku, x);
    }
    x.neto += v.uds;
    if (v.tipo === 'CREDIT_NOTE' || v.uds <= 0) continue;
    x.filas.push({ fecha: v.fecha, uds: v.uds });
    let f = facturas.get(v.cc);
    if (!f) {
      f = new Map();
      facturas.set(v.cc, f);
    }
    f.set(String(v.doc), (f.get(String(v.doc)) || 0) + v.ars);
  }
  /** @type {Map<string, Map<string, { compras: Compra[], habitual: number }>>} */
  const compras = new Map();
  for (const [cc, porSku] of crudo) {
    /** @type {Map<string, { compras: Compra[], habitual: number }>} */
    const m = new Map();
    for (const [sku, x] of porSku) {
      if (x.neto <= 0 || x.filas.length === 0) continue;
      const c = agruparCompras(x.filas, cfg.diasMismaCompra);
      m.set(sku, { compras: c, habitual: mediana(c.map((y) => y.uds)) });
    }
    if (m.size > 0) compras.set(cc, m);
  }
  /** @type {Map<string, number>} */
  const facturaMediana = new Map();
  for (const [cc, f] of facturas) facturaMediana.set(cc, mediana([...f.values()]));
  return { compras, facturaMediana };
}

/**
 * Posición de 0 a 1 según cuántos clientes distintos lo compraron hace poco.
 * Cuenta clientes y no unidades: una compra enorme no distorsiona.
 * @param {Articulo[]} articulos
 * @param {Map<string, Map<string, { compras: Compra[] }>>} compras
 * @param {string} hoy
 * @param {Config} cfg
 */
function calcularRotacion(articulos, compras, hoy, cfg) {
  /** @type {Map<string, number>} */
  const clientes = new Map(articulos.map((a) => [a.sku, 0]));
  for (const porSku of compras.values()) {
    for (const [sku, x] of porSku) {
      const ultima = x.compras[x.compras.length - 1].hasta;
      if (clientes.has(sku) && diasEntre(ultima, hoy) <= cfg.diasRotacion) {
        clientes.set(sku, (clientes.get(sku) || 0) + 1);
      }
    }
  }
  const orden = [...clientes.values()].sort((a, b) => a - b);
  /** @type {Map<string, number>} */
  const out = new Map();
  for (const [sku, n] of clientes) {
    out.set(sku, orden.length > 1 ? orden.indexOf(n) / (orden.length - 1) : 0);
  }
  return out;
}

/**
 * @param {{
 *   hoy: string, ventas: Venta[], clientes: Cliente[], articulos: Articulo[],
 *   pendientes: Map<string, Set<string>>, centros: Centro[],
 * }} datos `libre` ya viene neto de reservas; `pendientes` es por cardCode
 * @param {Config} [cfg]
 * @returns {{ pedidos: Pedido[], resumen: { clientes: number, conCompras: number, articulos: number,
 *   pedidos: number, historial: number, zona: number, chicos: number, total: number } }}
 */
export function calcularRecomendados(datos, cfg = CONFIG_DEFECTO) {
  const { hoy } = datos;
  const mes = Number(hoy.slice(5, 7));
  const { compras, facturaMediana } = resumirVentas(datos.ventas, cfg);

  const articulos = datos.articulos
    .filter((a) => a.precio > 0 && a.libre > 0)
    .map((a) => ({ ...a, temporada: estadoTemporada(a.desc, mes, cfg) }))
    .filter((a) => a.temporada.estado !== 'no');
  const rotacion = calcularRotacion(articulos, compras, hoy, cfg);

  const pos = resolverCoordenadas(datos.clientes, datos.centros, cfg);
  const clientes = datos.clientes.map((c) => ({ ...c, pos: pos.get(c.cardCode) || null }));
  const queCompraron = clientes.filter((c) => compras.has(c.cardCode));

  /** @type {Pedido[]} */
  const pedidos = [];

  for (const c of clientes) {
    const mias = compras.get(c.cardCode);
    const pendientes = datos.pendientes.get(c.cardCode);
    const { vecinos, radioKm } = elegirVecinos(c, queCompraron, cfg);

    /** @type {Record<'historial'|'zona', Linea[]>} */
    const lineas = { historial: [], zona: [] };
    for (const a of articulos) {
      if (pendientes?.has(a.sku)) continue;
      const mia = mias?.get(a.sku);
      let recompra = 0;
      let deVecinos = 0;
      let habitual = 0;
      let motivo = '';
      if (mia) {
        const dias = diasEntre(mia.compras[mia.compras.length - 1].hasta, hoy);
        recompra = puntajeRecompra(dias, cicloEstimado(mia.compras, cfg), mia.compras.length, cfg);
        // Lo compró hace poco: todavía no le toca, ni siquiera por temporada.
        if (recompra === 0) continue;
        habitual = mia.habitual;
        motivo = motivoRecompra({ compras: mia.compras, dias });
      } else {
        const cantidades = [];
        for (const v of vecinos) {
          const suya = compras.get(v)?.get(a.sku);
          if (suya) cantidades.push(suya.habitual);
        }
        if (cantidades.length < cfg.vecinosMinimos) continue;
        deVecinos = Math.min(1, cantidades.length / vecinos.length / cfg.proporcionPlena);
        habitual = mediana(cantidades);
        motivo = motivoVecinos(cantidades.length, radioKm, String(c.localidad || '').trim());
      }
      const razones = {
        recompra,
        vecinos: deVecinos,
        temporada: a.temporada.estado === 'si' ? 1 : 0,
        rotacion: rotacion.get(a.sku) || 0,
      };
      const puntaje =
        razones.recompra * cfg.pesos.recompra +
        razones.vecinos * cfg.pesos.vecinos +
        razones.temporada * cfg.pesos.temporada +
        razones.rotacion * cfg.pesos.rotacion;
      if (puntaje < cfg.puntajeMinimo) continue;
      const cantidad = Math.min(Math.ceil(habitual), Math.floor(a.libre * cfg.topeStock));
      if (cantidad < 1) continue;
      if (razones.temporada) motivo += `. Es temporada de ${a.temporada.nombre}`;
      lineas[mia ? 'historial' : 'zona'].push({
        sku: a.sku,
        desc: a.desc,
        cantidad,
        precio: a.precio,
        importe: cantidad * a.precio,
        puntaje: Math.round(puntaje * 100) / 100,
        razones,
        motivo,
      });
    }
    const tope = Math.min(
      cfg.maximoArs,
      Math.max(cfg.minimoArs, facturaMediana.get(c.cardCode) || 0)
    );
    const armar = (/** @type {Linea[]} */ ls) =>
      ls.length === 0
        ? null
        : armarPedido(
            ls.sort(
              (a, b) => b.puntaje - a.puntaje || b.importe - a.importe || comparar(a.sku, b.sku)
            ),
            tope,
            cfg
          );
    const historial = armar(lineas.historial);
    const zona = armar(lineas.zona);
    if (!historial && !zona) continue;
    pedidos.push({
      cardCode: c.cardCode,
      nombre: String(c.nombre || ''),
      razonSocial: String(c.razonSocial || ''),
      localidad: String(c.localidad || ''),
      provincia: String(c.provincia || ''),
      vendedor: String(c.vendedor || ''),
      clienteNuevo: !mias,
      total: (historial?.total ?? 0) + (zona?.total ?? 0),
      tope,
      vecinos: vecinos.length,
      radioKm,
      historial,
      zona,
    });
  }
  pedidos.sort((a, b) => b.total - a.total || comparar(a.cardCode, b.cardCode));
  const partes = pedidos.flatMap((p) => [p.historial, p.zona]).filter((x) => x !== null);
  return {
    pedidos,
    resumen: {
      clientes: clientes.length,
      conCompras: queCompraron.length,
      articulos: articulos.length,
      pedidos: pedidos.length,
      historial: pedidos.filter((p) => p.historial).length,
      zona: pedidos.filter((p) => p.zona).length,
      chicos: partes.filter((x) => x.total < cfg.minimoArs || x.lineas.length < cfg.minimoArticulos)
        .length,
      total: pedidos.reduce((s, p) => s + p.total, 0),
    },
  };
}
