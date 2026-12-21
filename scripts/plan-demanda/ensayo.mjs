// Plan de demanda: ensayo en solo lectura. No escribe en Firestore, BigQuery ni SAP.
//
//   node scripts/plan-demanda/ensayo.mjs [--vendedores=CLAVE1,CLAVE2] [--articulos=SKU1,SKU2,SKU3]
//                                        [--verificar] [--salida=ruta.md]
//
// Usa la credencial local de Google (ADC). Sin --vendedores toma los dos que más
// vendieron en los últimos 6 meses; sin --articulos, los tres con más unidades
// en órdenes de compra abiertas entre los que vendieron los dos. Con --verificar
// termina en 1 si algún control falla. El informe lleva nombres de vendedores:
// no se puede guardar dentro del repositorio.
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  calcularSugerencia,
  mesesHorizonte,
  normalizarVendorKey,
  plazoSugerido,
  sumarMeses,
} from '../../functions/core/plan-demanda-core.js';
import { leerDatosEnsayo, stockLibrePorSku } from '../../functions/core/plan-demanda-datos.js';
import { prepararArticulos } from '../../functions/core/recomendados-datos.js';

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(resolve(RAIZ, 'functions/index.js'));
const { Firestore } = require('@google-cloud/firestore');
const { BigQuery } = require('@google-cloud/bigquery');

const PROYECTO = 'app-vendedores-shimano';
const DEPOSITO_OC = '02';
const HORIZONTE = 12;
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const lista = (n) =>
  (arg(n) || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
const num = (n) => Math.round(n).toLocaleString('es-AR');

const db = new Firestore({ projectId: PROYECTO, preferRest: true });
const bq = new BigQuery({ projectId: PROYECTO, location: 'southamerica-east1' });
const ahora = Date.now();

const pedidosVendedores = lista('vendedores').map(normalizarVendorKey);
const datos = await leerDatosEnsayo({ db, bq, ahora, vendedores: pedidosVendedores });
const mesHoy = datos.hoy.slice(0, 7);
const desde6 = sumarMeses(mesHoy, -6);
const ultimos3 = [1, 2, 3].map((k) => sumarMeses(mesHoy, -k));

// Totales de los últimos 6 meses por vendedor y por vendedor+artículo.
const ventas6 = new Map();
const porVendedor = new Map();
for (const [clave, meses] of datos.referencia) {
  const [vk] = clave.split('__');
  const n = Object.entries(meses).reduce((s, [m, u]) => (m >= desde6 ? s + u : s), 0);
  ventas6.set(clave, n);
  porVendedor.set(vk, (porVendedor.get(vk) || 0) + n);
}
const vendedores = pedidosVendedores.length
  ? pedidosVendedores
  : [...porVendedor]
      .filter(([vk]) => vk !== 'SIN_ASIGNAR')
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([vk]) => vk);

const pendienteOC = (sku) =>
  (datos.ordenes.get(sku) || []).reduce((s, o) => s + o.pendiente, 0);
let articulos = lista('articulos').map((s) => s.toUpperCase());
if (!articulos.length) {
  const candidatos = new Set();
  for (const [clave, n] of ventas6) {
    const [vk, sku] = clave.split('__');
    if (vk === vendedores[0] && n > 0 && (ventas6.get(`${vendedores[1]}__${sku}`) || 0) > 0)
      candidatos.add(sku);
  }
  const juntos = (sku) =>
    (ventas6.get(`${vendedores[0]}__${sku}`) || 0) + (ventas6.get(`${vendedores[1]}__${sku}`) || 0);
  // Primero los que tienen órdenes de compra abiertas; a igualdad, los que más vendieron los dos.
  articulos = [...candidatos]
    .sort((a, b) => pendienteOC(b) - pendienteOC(a) || juntos(b) - juntos(a) || a.localeCompare(b))
    .slice(0, 3);
}

// Por artículo: stock, plazo, órdenes, referencia, plan de prueba y sugerencia.
const meses = mesesHorizonte(datos.hoy, HORIZONTE);
const casos = articulos.map((sku) => {
  const lineasPlazo = datos.plazos.get(sku) || [];
  const plazo = plazoSugerido(lineasPlazo);
  const ordenes = datos.ordenes.get(sku) || [];
  const referencia = Object.fromEntries(
    vendedores.map((vk) => [vk, datos.referencia.get(`${vk}__${sku}`) || {}])
  );
  /** @type {Record<string, number>} */
  const planeado = {};
  const planPorVendedor = {};
  for (const vk of vendedores) {
    const prom = ultimos3.reduce((s, m) => s + (referencia[vk][m] || 0), 0) / 3;
    planPorVendedor[vk] = Math.max(0, Math.round(prom));
    for (const m of meses) planeado[m] = (planeado[m] || 0) + planPorVendedor[vk];
  }
  const llegadas = ordenes
    .filter((o) => o.deposito === DEPOSITO_OC)
    .map((o) => ({ fecha: o.fechaLlegada, uds: o.pendiente }));
  const sugerencia = calcularSugerencia({
    meses,
    planeado,
    stockLibre: datos.stockLibre.get(sku) ?? 0,
    llegadas,
    hoy: datos.hoy,
    plazoMeses: plazo,
  });
  return {
    sku,
    ficha: datos.catalogo.get(sku),
    pre: datos.preLanzamiento.has(sku),
    libre: datos.stockLibre.get(sku) ?? 0,
    plazo,
    lineasPlazo: lineasPlazo.filter((l) => l.reqDate).length,
    ordenes,
    referencia,
    planPorVendedor,
    sugerencia,
  };
});

// ---------- Controles ----------
const controles = [];
const controlar = (nombre, ok, detalle = '') => controles.push({ nombre, ok, detalle });

controlar(
  '1. Dos vendedores y tres artículos',
  vendedores.length === 2 && articulos.length === 3,
  `${vendedores.length} vendedores, ${articulos.length} artículos`
);

{
  const r = calcularSugerencia({
    meses: mesesHorizonte('2026-12-20', 12),
    planeado: { '2027-02': 8, '2027-08': 10, '2027-09': 45, '2027-10': 20, '2027-11': 10, '2027-12': 25 },
    stockLibre: 18,
    llegadas: [
      { fecha: '2027-07-15', uds: 12 },
      { fecha: '2027-10-10', uds: 20 },
    ],
    hoy: '2026-12-20',
    plazoMeses: 4,
  });
  const s = (m) => r.filas.find((f) => f.mes === m).sugerido;
  const got = ['2027-08', '2027-09', '2027-10', '2027-11', '2027-12'].map(s);
  controlar(
    '2. Ejemplo del diseño (Stradic 3000)',
    JSON.stringify(got) === '[0,33,20,0,15]' && s('2027-02') === 0 && r.total === 68,
    `ago-dic ${got.join(', ')}; feb ${s('2027-02')}; total ${r.total}`
  );
}

{
  // Consulta independiente: una fila por línea, sumada acá.
  const [filas] = await bq.query({
    query: `-- planDemanda:control
SELECT vendedor_key, UPPER(item_code) AS item_code, CAST(doc_date AS STRING) AS fecha, cantidad
FROM \`app-vendedores-shimano.shimano_app.v_ventas_lineas\`
WHERE is_pesca = TRUE AND doc_date >= PARSE_DATE('%Y-%m-%d', @desde)
  AND vendedor_key IN UNNEST(@v) AND UPPER(item_code) IN UNNEST(@s)`,
    params: { desde: datos.desde, v: vendedores, s: articulos },
    types: { desde: 'STRING', v: ['STRING'], s: ['STRING'] },
    maximumBytesBilled: String(5 * 1024 ** 3),
  });
  const directo = new Map();
  for (const f of filas) {
    const k = `${normalizarVendorKey(f.vendedor_key)}__${f.item_code}__${f.fecha.slice(0, 7)}`;
    directo.set(k, (directo.get(k) || 0) + Number(f.cantidad));
  }
  const diferencias = [];
  for (const vk of vendedores)
    for (const sku of articulos) {
      const ref = datos.referencia.get(`${vk}__${sku}`) || {};
      const todos = new Set([
        ...Object.keys(ref),
        ...[...directo.keys()]
          .filter((k) => k.startsWith(`${vk}__${sku}__`))
          .map((k) => k.split('__')[2]),
      ]);
      for (const m of todos) {
        const a = ref[m] || 0;
        const b = directo.get(`${vk}__${sku}__${m}`) || 0;
        if (Math.abs(a - b) > 1e-6) diferencias.push(`${vk} ${sku} ${m}: ${a} contra ${b}`);
      }
    }
  controlar(
    '3. Referencia contra consulta directa',
    diferencias.length === 0 && filas.length > 0,
    diferencias.length ? diferencias.slice(0, 5).join('; ') : `${filas.length} líneas, sin diferencias`
  );
}

{
  const faltan = vendedores.filter(
    (vk) => !datos.clavesApp.has(vk) || !(porVendedor.get(vk) > 0)
  );
  controlar(
    '4. Vendedores con la misma clave en la app y en las facturas',
    faltan.length === 0,
    faltan.length ? `sin coincidencia: ${faltan.join(', ')}` : 'coinciden'
  );
}

{
  const doc = async (r) => (await db.doc(r).get()).data() || {};
  const [snapshot, precios, temporales, pedidosSnap, trozosSnap] = await Promise.all([
    doc('app_config/stock_snapshot'),
    doc('app_config/price_list'),
    doc('app_config/price_list_temporal'),
    db.collection('pedidos').where('closedAt', '==', null).get(),
    db.collection('product_catalog').get(),
  ]);
  const pedidos = pedidosSnap.docs.map((d) => d.data());
  const catalogo = trozosSnap.docs.flatMap((d) => d.data().items || []);
  const rec = new Map(
    prepararArticulos({
      snapshot,
      precios: precios.prices,
      preciosTemporales: temporales.prices,
      catalogo,
      pedidos,
      ahora,
    }).map((a) => [a.sku, a.libre])
  );
  const propio = stockLibrePorSku({ snapshot, pedidos, ahora });
  const controlados = [];
  const sinControl = [];
  const distintos = [];
  for (const sku of articulos) {
    if (!rec.has(sku)) {
      sinControl.push(sku);
      continue;
    }
    controlados.push(sku);
    if (rec.get(sku) !== propio.get(sku)) distintos.push(`${sku}: ${propio.get(sku)} contra ${rec.get(sku)}`);
  }
  controlar(
    '5. Stock libre igual al de Pedidos recomendados',
    controlados.length > 0 && distintos.length === 0,
    `${controlados.length} controlados${sinControl.length ? `, sin control (sin precio o sin stock): ${sinControl.join(', ')}` : ''}${distintos.length ? `; distintos: ${distintos.join('; ')}` : ''}`
  );
}

{
  const malos = casos.filter(
    (c) =>
      c.sugerencia.filas.some((f) => f.sugerido < 0) ||
      c.sugerencia.total !==
        Math.max(0, ...c.sugerencia.filas.map((f) => f.acumulado - f.disponible))
  );
  controlar(
    '6. Sugerencia de prueba sin negativos y con total correcto',
    malos.length === 0,
    malos.length ? malos.map((c) => c.sku).join(', ') : 'bien'
  );
}

{
  const distintas = casos.flatMap((c) =>
    c.ordenes.filter((o) => o.unidadDistinta).map((o) => `${c.sku} OC ${o.docNum}`)
  );
  const comparadas = casos.reduce((s, c) => s + c.ordenes.length, 0);
  controlar(
    '7. Órdenes de compra en la misma unidad que las ventas',
    comparadas > 0 && distintas.length === 0,
    distintas.length
      ? distintas.slice(0, 5).join(', ')
      : comparadas
        ? `misma unidad (${comparadas} líneas)`
        : 'sin órdenes para comparar: no cuenta como prueba'
  );
}

// ---------- Informe ----------
const md = [];
md.push('# Plan de demanda: ensayo de la fase 1', '');
md.push(
  `Datos del ${datos.hoy}. Solo lectura: no se guardó nada en la app, en BigQuery ni en SAP.`,
  ''
);
md.push(`Vendedores: ${vendedores.join(' y ')}. Artículos: ${articulos.join(', ')}.`, '');
md.push(
  'Referencia = unidades netas (facturas menos notas de crédito) vendidas a la cartera de cada vendedor. ' +
    `Las órdenes de compra que suman como "en camino" son las del depósito ${DEPOSITO_OC}.`,
  ''
);
md.push('## Controles', '', '| Control | Resultado | Detalle |', '|---|---|---|');
for (const c of controles) md.push(`| ${c.nombre} | ${c.ok ? 'OK' : 'FALLA'} | ${c.detalle} |`);
// Órdenes de compra abiertas por depósito, y cuántas son de artículos de pesca (catálogo de la app).
const resumenOC = new Map();
for (const [sku, ordenes] of datos.ordenes)
  for (const o of ordenes) {
    const r = resumenOC.get(o.deposito) || { lineas: 0, uds: 0, pesca: 0 };
    r.lineas++;
    r.uds += o.pendiente;
    if (datos.catalogo.has(sku)) r.pesca++;
    resumenOC.set(o.deposito, r);
  }
const lineasPesca = [...resumenOC.values()].reduce((s, r) => s + r.pesca, 0);
md.push('', '## Mercadería en camino de pesca', '');
md.push(
  lineasPesca
    ? `Hay ${lineasPesca} líneas abiertas de órdenes de compra de artículos de pesca.`
    : '**No hay ninguna orden de compra abierta de artículos de pesca.** Todas las abiertas son de otros artículos (bike y gastos). Hoy el módulo no tiene de dónde sacar lo que viene en camino.',
  '',
  '| Depósito | Líneas abiertas | Unidades pendientes | De pesca |',
  '|---|---|---|---|'
);
for (const [d, r] of [...resumenOC].sort())
  md.push(`| ${d || '—'} | ${r.lineas} | ${num(r.uds)} | ${r.pesca} |`);
md.push(
  '',
  'Nota: el control 3 compara dos consultas sobre la misma vista. Detecta errores de agrupación, mes y filtro, no errores de la vista.'
);

const mesesRef = Array.from({ length: 12 }, (_, i) => sumarMeses(mesHoy, i - 11));
for (const c of casos) {
  md.push('', `## ${c.sku}: ${c.ficha?.desc || '(no está en el catálogo)'}`, '');
  md.push(
    `Stock libre hoy: **${num(c.libre)}**. Plazo sugerido: **${c.plazo ?? 'sin datos'}${c.plazo != null ? ' meses' : ''}** ` +
      `(según ${c.lineasPlazo} líneas de órdenes de compra).${c.pre ? ' Prelanzamiento.' : ''}`,
    ''
  );
  md.push('### Órdenes de compra abiertas', '');
  if (!c.ordenes.length) md.push('No tiene órdenes de compra abiertas.');
  else {
    md.push(
      '| OC | Emitida | Depósito | Pendiente | Envío (ShipDate) | Pedida (U_reqDate) | U_posDate | Prometida (U_proDate) | Elegida |',
      '|---|---|---|---|---|---|---|---|---|'
    );
    const f = (v) => (v ? String(v).slice(0, 10) : '—');
    for (const o of c.ordenes)
      md.push(
        `| ${o.docNum} | ${f(o.docDate)} | ${o.deposito} | ${num(o.pendiente)} | ${f(o.fechas.ship)} | ${f(o.fechas.req)} | ${f(o.fechas.pos)} | ${f(o.fechas.pro)} | ${o.fechaLlegada || 'sin fecha'} |`
      );
  }
  md.push('', '### Vendido por mes (últimos 12 meses)', '');
  md.push(`| Vendedor | ${mesesRef.join(' | ')} |`, `|---|${mesesRef.map(() => '---').join('|')}|`);
  for (const vk of vendedores)
    md.push(`| ${vk} | ${mesesRef.map((m) => num(c.referencia[vk][m] || 0)).join(' | ')} |`);
  md.push(
    '',
    '### Sugerencia con un plan de prueba (no lo cargó nadie): promedio de los últimos 3 meses',
    '',
    `Plan por mes: ${vendedores.map((vk) => `${vk} ${c.planPorVendedor[vk]}`).join(', ')}.` +
      (c.sugerencia.sinFecha ? ` En camino sin fecha (no suma): ${num(c.sugerencia.sinFecha)}.` : ''),
    ''
  );
  md.push('| Mes | Planeado | Acumulado | Disponible antes del mes | Sugerido | Pedir antes de | Tarde |', '|---|---|---|---|---|---|---|');
  for (const f of c.sugerencia.filas)
    md.push(
      `| ${f.mes} | ${f.planeado} | ${f.acumulado} | ${f.disponible} | ${f.sugerido} | ${f.pedirAntesDe ?? '—'} | ${f.tarde ? 'sí' : ''} |`
    );
  md.push(`| **Total** | | | | **${c.sugerencia.total}** | | |`);
}

md.push(
  '',
  '## Para decidir',
  '',
  '1. ¿Qué fecha vale como llegada estimada? Hoy se elige la prometida (U_proDate) si es válida y no es 25/12/2028; si no, la pedida (U_reqDate); si no, la de envío.',
  `2. ¿Las órdenes del depósito ${DEPOSITO_OC} son las que llegan al stock de pesca (depósito 11)? ¿Cuentan las de otros depósitos?`
);

const bien = controles.filter((c) => c.ok).length;
const salida = arg('salida');
if (salida) {
  const ruta = resolve(salida);
  if (!relative(RAIZ, ruta).startsWith('..')) {
    console.error('El informe tiene nombres de vendedores: guardalo fuera del repositorio.');
    process.exit(1);
  }
  writeFileSync(ruta, `${md.join('\n')}\n`);
  console.log(`Informe: ${ruta}`);
}
for (const c of controles) console.log(`${c.ok ? 'OK   ' : 'FALLA'} ${c.nombre}: ${c.detalle}`);
console.log(`Controles: ${bien} de ${controles.length} bien`);
if (process.argv.includes('--verificar') && bien !== controles.length) process.exit(1);
