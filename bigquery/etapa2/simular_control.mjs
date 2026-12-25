// Imprime un control con cada tabla de shimano_stg reemplazada por el SELECT de su script de
// creación. Sirve para ver el resultado ANTES de crear la tabla: es una sola consulta de lectura.
//   node bigquery/etapa2/simular_control.mjs control_app_clientes.sql | bq query --use_legacy_sql=false
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));
const leer = (archivo) => readFileSync(join(DIR, archivo), 'utf8').replace(/\r\n/g, '\n');

/** SELECT del script que crea la tabla o la vista. */
function selectDe(tabla) {
  const archivo = readdirSync(DIR).find((f) => /^\d\d_/.test(f) && f.slice(3) === `${tabla}.sql`);
  const partes = archivo ? leer(archivo).split('\nAS SELECT') : [];
  if (partes.length !== 2) throw new Error(`No encuentro el SELECT que crea ${tabla}`);
  return `SELECT ${partes[1].trim().replace(/;$/, '')}`;
}

export function simular(archivo) {
  return leer(archivo).replace(
    /`app-vendedores-shimano\.shimano_stg\.(\w+)`/g,
    (_, tabla) => `(\n${selectDe(tabla)}\n)`
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('Falta el nombre del control');
  process.stdout.write(simular(process.argv[2]));
}
