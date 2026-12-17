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
  const suma = p.lineas.reduce((s, l) => s + l.cantidad * (art.get(l.sku)?.precio ?? 0), 0);
  controlar(suma === p.total, `${q}: el total no cierra`);
  controlar(p.total >= cfg.minimoArs, `${q}: no llega al mínimo`);
  controlar(p.lineas.length >= cfg.minimoArticulos, `${q}: pocos artículos`);
  controlar(new Set(p.lineas.map((l) => l.sku)).size === p.lineas.length, `${q}: repetidos`);
  for (const l of p.lineas) {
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
  const v = porVendedor.get(c.vendedor) || { clientes: 0, pedidos: 0, total: 0 };
  v.clientes++;
  porVendedor.set(c.vendedor, v);
}
for (const p of pedidos) {
  const v = porVendedor.get(p.vendedor);
  v.pedidos++;
  v.total += p.total;
}
const unidades = new Map();
for (const p of pedidos)
  for (const l of p.lineas) unidades.set(l.sku, (unidades.get(l.sku) || 0) + l.cantidad);
const repetidos = [...unidades].filter(([sku, n]) => n > art.get(sku).libre);
const montos = pedidos.map((p) => p.total).sort((a, b) => a - b);

const md = [];
md.push('# Pedidos recomendados: ensayo de la Fase 1', '');
md.push(`Datos del ${datos.hoy}. Solo lectura: no se guardó nada en la app ni en SAP.`, '');
md.push('## Toda la cartera', '');
md.push('| | |', '|---|---|');
md.push(`| Clientes activos con vendedor | ${resumen.clientes} |`);
md.push(`| De ellos, con compras | ${resumen.conCompras} |`);
md.push(`| Artículos con stock libre | ${resumen.articulos} |`);
md.push(`| **Clientes con pedido recomendado** | **${resumen.pedidos}** |`);
md.push(`| De ellos, clientes nuevos | ${pedidos.filter((p) => p.clienteNuevo).length} |`);
md.push(`| Monto del pedido del medio | ${pesos(montos[Math.floor(montos.length / 2)] || 0)} |`);
md.push(`| Sin pedido: no llegan al millón | ${resumen.sinPedido.noLlegaAlMinimo} |`);
md.push(`| Sin pedido: ningún artículo con motivo | ${resumen.sinPedido.sinArticulos} |`);
md.push(`| Sin pedido: menos de 3 artículos | ${resumen.sinPedido.pocosArticulos} |`);
md.push(`| Artículos que no alcanzan si todos aceptan | ${repetidos.length} |`, '');
md.push('| Vendedor | Clientes | Con pedido | Monto |', '|---|---|---|---|');
for (const [v, x] of [...porVendedor].sort((a, b) => b[1].total - a[1].total)) {
  md.push(`| ${v} | ${x.clientes} | ${x.pedidos} | ${pesos(x.total)} |`);
}
for (const p of casos) {
  md.push('', `## ${p.nombre}${p.razonSocial && p.razonSocial !== p.nombre ? ` / ${p.razonSocial}` : ''} (${p.localidad}, ${p.provincia})`, '');
  const n = fechas.get(p.cardCode)?.size || 0;
  md.push(
    `Vendedor: ${p.vendedor}. Días con compras: ${n}. Casas comparables: ${p.vecinos}` +
      `${p.radioKm ? ` a menos de ${p.radioKm} km` : ' en su localidad'}. Máximo: ${pesos(p.tope)}.`,
    ''
  );
  md.push('| Artículo | Por qué | Cant. | Precio | Importe | Puntaje |', '|---|---|---|---|---|---|');
  for (const l of p.lineas) {
    md.push(
      `| ${l.desc.replace(/\|/g, '/').slice(0, 80)} (${l.sku}) | ${l.motivo} | ${l.cantidad} | ${pesos(l.precio)} | ${pesos(l.importe)} | ${l.puntaje.toFixed(0)} |`
    );
  }
  md.push(`| **Total sin IVA** | | | | **${pesos(p.total)}** | |`);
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
