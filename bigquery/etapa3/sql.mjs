// Imprime el SQL de la etapa 3. No ejecuta nada.
//   node bigquery/etapa3/sql.mjs crear dim_fecha      crea la tabla (igual que modeloBqCF)
//   node bigquery/etapa3/sql.mjs simular dim_fecha    el control, con las tablas del modelo
//                                                     reemplazadas por su SELECT: solo lee
//   node bigquery/etapa3/sql.mjs control dim_fecha    el control sobre las tablas ya creadas
//   node bigquery/etapa3/sql.mjs volver dim_fecha     la borra (ver VUELTA_ATRAS en el LEEME)
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { leerSelect, MODELOS, sqlCrear } from '../../functions/core/modelo-core.js';

const DIR = dirname(fileURLToPath(import.meta.url));
const leer = (archivo) => readFileSync(join(DIR, archivo), 'utf8').replace(/\r\n/g, '\n');
const REF = /`app-vendedores-shimano\.shimano_model\.(\w+)`/g;

/** Tablas crudas que crea otro PR. Para simular: los códigos que ya usan los clientes. */
const TODAVIA_NO = {
  'shimano_app.sap_sales_persons_raw': `(
  SELECT DISTINCT sales_person_code, CAST(NULL AS STRING) AS sales_person_name, 'tYES' AS active
  FROM \`app-vendedores-shimano.shimano_app.sap_bp_raw\`)`,
};
const sinCrear = (texto) =>
  Object.entries(TODAVIA_NO).reduce(
    (t, [tabla, sub]) => t.replaceAll(`\`app-vendedores-shimano.${tabla}\``, sub),
    texto
  );

/** SELECT de una tabla: el de la función o, en las que se editan a mano, el de su siembra. */
export function selectDe(tabla) {
  if (MODELOS.some((m) => m.tabla === tabla)) return leerSelect(tabla);
  const archivo = `sembrar_${tabla}.sql`;
  const partes = existsSync(join(DIR, archivo)) ? leer(archivo).split('\nAS\n') : [];
  if (partes.length !== 2) throw new Error(`No encuentro el SELECT de ${tabla}`);
  return partes[1].trim().replace(/;$/, '');
}

/** Un WITH con cada tabla del modelo que haga falta, en orden de dependencias. */
export function simular(sql) {
  const listas = new Map();
  const cambiar = (texto) =>
    sinCrear(texto).replace(REF, (_, t) => {
      if (!listas.has(t)) {
        const cuerpo = cambiar(selectDe(t));
        listas.set(t, cuerpo);
      }
      return `simulada_${t}`;
    });
  const final = cambiar(sql);
  if (!listas.size) return final;
  const ctes = [...listas].map(([t, cuerpo]) => `simulada_${t} AS (\n${cuerpo}\n)`);
  return `WITH ${ctes.join(',\n')}\nSELECT * FROM (\n${final.trim().replace(/;$/, '')}\n)`;
}

const comandos = {
  crear: (t) => `${sqlCrear(MODELOS.find((m) => m.tabla === t))};`,
  simular: (t) => simular(leer(`control_${t}.sql`)),
  control: (t) => leer(`control_${t}.sql`),
  volver: (t) => leer(`${t}_vuelta_atras.sql`),
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , comando, tabla] = process.argv;
  if (!comandos[comando] || !tabla) throw new Error('Uso: sql.mjs crear|simular|control|volver tabla');
  process.stdout.write(`${comandos[comando](tabla)}\n`);
}
