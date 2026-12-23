// @ts-check
/**
 * Cuántas tarjetas pasarían a Depósito, con la planilla y los pedidos reales.
 * Solo lee archivos locales; muestra totales, nunca clientes ni remitos.
 *
 *   npm i --no-save xlsx
 *   node scripts/deposito-nur/simular.mjs planilla.xlsx pedidos.json remitos.json
 *
 * Los dos .json salen de datos.sql. Guardar todo fuera del repo: es público.
 */
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { simular } from './simular-core.mjs';

const rutas = process.argv.slice(2).map((r) => resolve(r));
if (rutas.length !== 3) {
  console.error('Uso: node scripts/deposito-nur/simular.mjs planilla.xlsx pedidos.json remitos.json');
  process.exit(2);
}
const repo = resolve(import.meta.dirname, '../..');
if (rutas.some((r) => !relative(repo, r).startsWith('..') && !/^[a-z]:/i.test(relative(repo, r)))) {
  console.error('Los archivos con datos reales no pueden estar dentro del repo: es público.');
  process.exit(2);
}

/** Lista JSON o una fila por línea. @param {string} ruta @returns {any[]} */
const leerJson = (ruta) => {
  const t = readFileSync(ruta, 'utf8').replace(/^\uFEFF/, '').trim();
  return t.startsWith('[')
    ? JSON.parse(t)
    : t.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
};
const nombreXlsx = 'xlsx';
const { default: XLSX } = await import(nombreXlsx);
const libro = XLSX.read(readFileSync(rutas[0]));
/** @param {string} nombre @returns {unknown[][]} */
const hoja = (nombre) => {
  const h = libro.Sheets[nombre];
  if (!h) throw new Error(`Falta la hoja "${nombre}"`);
  // Desde A1 y sin saltear filas vacías: las posiciones tienen que coincidir.
  const { e } = XLSX.utils.decode_range(h['!ref']);
  return XLSX.utils.sheet_to_json(h, {
    header: 1,
    raw: true,
    blankrows: true,
    range: { s: { r: 0, c: 0 }, e },
  });
};

const resultado = simular({
  hojas: { seguimiento: hoja('Seguimiento'), entregas: hoja('Datos Entregas') },
  pedidos: leerJson(rutas[1]).map(({ id, data }) => ({
    id,
    ...(typeof data === 'string' ? JSON.parse(data) : data),
  })),
  remitosSap: leerJson(rutas[2]),
  ahora: Date.now(),
});
console.log(JSON.stringify(resultado, null, 2));
process.exit(resultado.totalCoincide ? 0 : 1);
