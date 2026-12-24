// Pedidos recomendados: ensayo en solo lectura. No escribe en Firestore, BigQuery ni SAP.
//
//   node scripts/recomendados/ensayo.mjs --verificar [--clientes=COD1,COD2] [--salida=ruta.md]
//
// Usa la credencial local de Google (ADC). Sin --clientes elige tres casos
// distintos. Con --verificar termina en 1 si algún control falla. El informe
// lleva datos de clientes: por eso no se puede guardar dentro del repositorio.
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  calcularRecomendados,
  estadoTemporada,
  normalizarConfig,
} from '../../functions/core/recomendados-core.js';
import { leerDatos } from '../../functions/core/recomendados-datos.js';

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(resolve(RAIZ, 'functions/index.js'));
const { Firestore } = require('@google-cloud/firestore');
const { BigQuery } = require('@google-cloud/bigquery');

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const pesos = (n) => `$ ${Math.round(n).toLocaleString('es-AR')}`;
const PROYECTO = 'app-vendedores-shimano';

const t0 = Date.now();
const { datos, config } = await leerDatos({
  db: new Firestore({ projectId: PROYECTO, preferRest: true }),
  bq: new BigQuery({ projectId: PROYECTO, location: 'southamerica-east1' }),
  ahora: t0,
});
const t1 = Date.now();
const cfg = normalizarConfig(config);
const { pedidos, resumen } = calcularRecomendados(datos, cfg);
const t2 = Date.now();
const TITULO = { historial: 'Desde su historial', zona: 'Según la zona' };
const partesDe = (p) => Object.keys(TITULO).filter((t) => p[t]).map((t) => ({ tipo: t, ...p[t] }));
const partes = pedidos.flatMap(partesDe);
const esChico = (x) => x.total < cfg.minimoArs || x.lineas.length < cfg.minimoArticulos;

// Tres casos: los pedidos por parámetro y, si faltan, uno del interior, uno con
// una sola compra y el más grande.
const fechas = new Map();
for (const v of datos.ventas) {
  if (v.tipo === 'CREDIT_NOTE') continue;
  if (!fechas.has(v.cc)) fechas.set(v.cc, new Set());
  fechas.get(v.cc).add(v.fecha);
}
const pedidosPorParametro = (arg('clientes') || '').split(',').filter(Boolean);
const casos = [];
const sumar = (p) => {
  if (p && casos.length < 3 && !casos.includes(p)) casos.push(p);
};
for (const cc of pedidosPorParametro) sumar(pedidos.find((p) => p.cardCode === cc));
sumar(pedidos.find((p) => !p.clienteNuevo && (p.radioKm ?? 0) > 25));
sumar(pedidos.find((p) => fechas.get(p.cardCode)?.size === 1 && !casos.includes(p)));
for (const p of pedidos) sumar(p);

// Controles: se rehacen contra los datos de entrada, no contra lo que dice el pedido.
const fallas = [];
const controlar = (ok, texto) => {
  if (!ok) fallas.push(texto);
};
const compraron = new Set(datos.ventas.filter((v) => v.uds > 0).map((v) => `${v.cc}|${v.sku}`));
const netas = new Map();
for (const v of datos.ventas) {
  const k = `${v.cc}|${v.sku}`;
  netas.set(k, (netas.get(k) || 0) + v.uds);
}
const art = new Map(datos.articulos.map((a) => [a.sku, a]));
const mes = Number(datos.hoy.slice(5, 7));
controlar(casos.length === 3, `se esperaban 3 clientes de muestra y hay ${casos.length}`);
for (const cc of pedidosPorParametro) {
  controlar(
    pedidos.some((p) => p.cardCode === cc),
    'un cliente pedido por parámetro no tiene pedido recomendado'
  );
}
controlar(resumen.clientes >= 200, `pocos clientes: ${resumen.clientes}`);
controlar(resumen.articulos >= 100, `pocos artículos con stock: ${resumen.articulos}`);
controlar(pedidos.length >= 50, `pocos pedidos: ${pedidos.length}`);
for (const p of pedidos) {
  const q = `pedido ${pedidos.indexOf(p) + 1}`;
  const lineas = partesDe(p).flatMap((x) => x.lineas);
  for (const x of partesDe(p)) {
    const suma = x.lineas.reduce((s, l) => s + l.cantidad * (art.get(l.sku)?.precio ?? 0), 0);
    controlar(suma === x.total && x.lineas.length > 0, `${q}: el total no cierra`);
    for (const l of x.lineas) {
      const compro = compraron.has(`${p.cardCode}|${l.sku}`);
      if (x.tipo === 'historial') controlar(compro, `${q}: historial con algo que no compró`);
      else controlar(!compro || netas.get(`${p.cardCode}|${l.sku}`) <= 0, `${q}: zona con algo que ya compró`);
    }
  }
  controlar(!p.clienteNuevo || !p.historial, `${q}: cliente nuevo con historial`);
  controlar(new Set(lineas.map((l) => l.sku)).size === lineas.length, `${q}: repetidos`);
  for (const l of lineas) {
    const a = art.get(l.sku);
    controlar(a && l.cantidad >= 1, `${q}: artículo sin stock o cantidad 0`);
    controlar(a && l.cantidad <= a.libre * cfg.topeStock, `${q}: supera el tope de stock`);
    controlar(!datos.pendientes.get(p.cardCode)?.has(l.sku), `${q}: ofrece algo ya pedido`);
    controlar(estadoTemporada(l.desc, mes, cfg).estado !== 'no', `${q}: fuera de temporada`);
    controlar(l.motivo.length > 10, `${q}: artículo sin motivo`);
  }
}
const inverso = calcularRecomendados(
  {
    ...datos,
    ventas: [...datos.ventas].reverse(),
    clientes: [...datos.clientes].reverse(),
    articulos: [...datos.articulos].reverse(),
  },
  cfg
);
controlar(
  JSON.stringify(inverso.pedidos) === JSON.stringify(pedidos),
  'dos corridas con los mismos datos no dan lo mismo'
);

const porVendedor = new Map();
for (const c of datos.clientes) {
  const v = porVendedor.get(c.vendedor) || { clientes: 0, historial: 0, zona: 0, total: 0 };
  v.clientes++;
  porVendedor.set(c.vendedor, v);
}
for (const p of pedidos) {
  const v = porVendedor.get(p.vendedor);
  if (p.historial) v.historial++;
  if (p.zona) v.zona++;
  v.total += p.total;
}
const unidades = new Map();
for (const p of partes)
  for (const l of p.lineas) unidades.set(l.sku, (unidades.get(l.sku) || 0) + l.cantidad);
const repetidos = [...unidades].filter(([sku, n]) => n > art.get(sku).libre);
const mediana = (t) => {
  const m = partes.filter((x) => x.tipo === t).map((x) => x.total).sort((a, b) => a - b);
  return m[Math.floor(m.length / 2)] || 0;
};
const chicos = (t) => partes.filter((x) => x.tipo === t && esChico(x)).length;

const md = [];
md.push('# Pedidos recomendados: ensayo de historial y zona', '');
md.push(`Datos del ${datos.hoy}. Solo lectura: no se guardó nada en la app ni en SAP.`, '');
md.push('## Toda la cartera', '');
md.push('| | |', '|---|---|');
md.push(`| Clientes activos con vendedor | ${resumen.clientes} |`);
md.push(`| De ellos, con compras | ${resumen.conCompras} |`);
md.push(`| Artículos con stock libre | ${resumen.articulos} |`);
md.push(`| **Clientes con algún pedido** | **${resumen.pedidos}** |`);
md.push(`| Con los dos | ${pedidos.filter((p) => p.historial && p.zona).length} |`);
md.push(`| Solo historial | ${pedidos.filter((p) => !p.zona).length} |`);
md.push(`| Solo zona: nunca compró | ${pedidos.filter((p) => p.clienteNuevo).length} |`);
md.push(`| Solo zona: nada para reponer hoy | ${pedidos.filter((p) => !p.historial && !p.clienteNuevo).length} |`);
for (const t of Object.keys(TITULO)) {
  md.push(`| ${TITULO[t]}: pedidos | ${resumen[t]} |`);
  md.push(`| ${TITULO[t]}: chicos (con aviso) | ${chicos(t)} |`);
  md.push(`| ${TITULO[t]}: monto del medio | ${pesos(mediana(t))} |`);
}
md.push(`| Menos de $ 100.000 | ${partes.filter((x) => x.total < 100000).length} |`);
md.push(`| Artículos que no alcanzan si todos aceptan | ${repetidos.length} |`, '');
md.push('| Vendedor | Clientes | Historial | Zona | Monto |', '|---|---|---|---|---|');
for (const [v, x] of [...porVendedor].sort((a, b) => b[1].total - a[1].total)) {
  md.push(`| ${v} | ${x.clientes} | ${x.historial} | ${x.zona} | ${pesos(x.total)} |`);
}
for (const p of casos) {
  md.push('', `## ${p.nombre}${p.razonSocial && p.razonSocial !== p.nombre ? ` / ${p.razonSocial}` : ''} (${p.localidad}, ${p.provincia})`, '');
  const n = fechas.get(p.cardCode)?.size || 0;
  md.push(
    `Vendedor: ${p.vendedor}. Días con compras: ${n}. Casas comparables: ${p.vecinos}` +
      `${p.radioKm ? ` a menos de ${p.radioKm} km` : ' en su localidad'}. Máximo: ${pesos(p.tope)}.`,
    ''
  );
  for (const x of partesDe(p)) {
  md.push('', `### ${TITULO[x.tipo]}`, '');
  md.push('| Artículo | Por qué | Cant. | Precio | Importe | Puntaje |', '|---|---|---|---|---|---|');
  for (const l of x.lineas) {
    md.push(
      `| ${l.desc.replace(/\|/g, '/').slice(0, 80)} (${l.sku}) | ${l.motivo} | ${l.cantidad} | ${pesos(l.precio)} | ${pesos(l.importe)} | ${l.puntaje.toFixed(0)} |`
    );
  }
  md.push(`| **Total sin IVA** | | | | **${pesos(x.total)}** | |`);
  }
}
const informe = `${md.join('\n')}\n`;

const salida = arg('salida');
if (salida) {
  const destino = resolve(salida);
  if (!relative(RAIZ, destino).startsWith('..') && !/^[A-Za-z]:/.test(relative(RAIZ, destino))) {
    console.error('El informe lleva datos de clientes: guardalo fuera del repositorio.');
    process.exit(2);
  }
  writeFileSync(destino, informe, 'utf8');
  console.log('informe guardado');
}
console.log(
  `lectura ${t1 - t0} ms, cálculo ${t2 - t1} ms, ventas ${datos.ventas.length}, clientes ${resumen.clientes}, artículos ${resumen.articulos}, pedidos ${pedidos.length}`
);
if (process.argv.includes('--verificar')) {
  if (fallas.length > 0) {
    console.error(`GATE: FALLÓ (${fallas.length})`);
    for (const f of [...new Set(fallas)].slice(0, 20)) console.error(` - ${f}`);
    process.exit(1);
  }
  console.log(`GATE: OK (${pedidos.length} pedidos controlados)`);
}
