// @ts-check
// Etapa 0 del plan de normalización de BigQuery: las copias del repo que
// vuelven a crear una vista arreglada tienen que tener la misma definición que
// bigquery/etapa0/nueva/. Si no, volver a desplegarlas deshace el arreglo en
// producción.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const leer = (/** @type {string} */ ruta) =>
  readFileSync(new URL(`../../${ruta}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const nueva = (/** @type {string} */ vista) => leer(`bigquery/etapa0/nueva/${vista}.sql`);

/**
 * Sentencia CREATE ... VIEW de `vista` dentro de `texto`, hasta su `;` final.
 * Ignora `;` y paréntesis dentro de comentarios y textos entre comillas.
 */
function sentencia(/** @type {string} */ texto, /** @type {string} */ vista) {
  const marca = `CREATE OR REPLACE VIEW \`app-vendedores-shimano.shimano_app.${vista}\``;
  const inicio = texto.indexOf(marca);
  if (inicio < 0) throw new Error(`no encontré ${vista}`);
  let profundidad = 0;
  for (let i = inicio; i < texto.length; i++) {
    const c = texto[i];
    const sig = texto[i + 1];
    if ((c === '-' && sig === '-') || c === '#') {
      const fin = texto.indexOf('\n', i);
      i = fin < 0 ? texto.length : fin;
    } else if (c === '/' && sig === '*') {
      const fin = texto.indexOf('*/', i + 2);
      i = fin < 0 ? texto.length : fin + 1;
    } else if (c === "'" || c === '"' || c === '`') {
      for (i++; i < texto.length && texto[i] !== c; i++) if (texto[i] === '\\') i++;
    } else if (c === '(') profundidad++;
    else if (c === ')') profundidad--;
    else if (c === ';' && profundidad === 0) return texto.slice(inicio, i + 1);
  }
  return texto.slice(inicio);
}

/**
 * Cuerpo de la vista: sin los comentarios de cabecera del archivo, sin el
 * encabezado CREATE ... AS, sin `;` final ni espacios al final de línea.
 */
function cuerpo(/** @type {string} */ sql) {
  return sql
    .replace(/^(?:[ \t]*(?:--[^\n]*)?\n)*/, '')
    .replace(/^CREATE OR REPLACE VIEW `[^`]+`\s*(?:OPTIONS\s*\([\s\S]*?\)\s*)?AS\s+/, '')
    .replace(/[ \t]+$/gm, '')
    .trim()
    .replace(/;$/, '')
    .trimEnd();
}

const canonico = (/** @type {string} */ vista) => cuerpo(sentencia(nueva(vista), vista));

// Archivo del repo -> vistas que crea como sentencia completa.
const SENTENCIAS = {
  'bigquery/views.sql': [
    'v_ventas_lineas',
    'v_backorder_dashboard',
    'v_backorder_reconstruido_mensual',
    'v_deuda_facturas_detalle',
    'v_cartera_vendor',
    'v_targets',
    'v_facturado_cobrado_deuda_por_vendedor',
    'v_conversion_leads_mensual',
  ],
  // Lo despliega deploy_cobranzas.py entero: con la versión vieja deshace el error 8.
  'bigquery/cobranzas_bike.sql': ['v_deuda_facturas_detalle'],
  // Salida de deploy_slp_asignado.py, que la reescribe desde la DDL viva de
  // producción. Si al regenerarla este test falla, la vista de producción ya no
  // es la de etapa0/nueva: revisar la diferencia antes de actualizar una u otra.
  'bigquery/slp_asignado/generated/01_v_ventas_lineas.sql': ['v_ventas_lineas'],
  'bigquery/slp_asignado/generated/10_v_conversion_leads_mensual.sql': [
    'v_conversion_leads_mensual',
  ],
  'bigquery/views/v_ventas_lineas_pre_es_bike.sql': ['v_ventas_lineas'],
};
// Archivos que tienen solo el cuerpo; el script que los despliega agrega el encabezado.
const CUERPOS = {
  'bigquery/views/v_rentabilidad_pesca.sql': 'v_rentabilidad_pesca',
  'bigquery/views/v_rentabilidad_bike.sql': 'v_rentabilidad_bike',
};
// Script -> archivo vigilado del que toma la definición.
const SCRIPTS = {
  'scripts/apply_v_rentabilidad_pesca.py': /'views'\s*\/\s*'v_rentabilidad_pesca\.sql'/,
  'scripts/deploy_conciliacion_paiva.py': /'views'\s*\/\s*'v_rentabilidad_bike\.sql'/,
  'bigquery/deploy_rentabilidad_bike.py': /'views'\s*\/\s*'v_rentabilidad_bike\.sql'/,
  'scripts/apply_credit_notes_fix.py': /'bigquery'\s*\/\s*'views\.sql'/,
  'scripts/apply_v_targets.py': /'bigquery'\s*\/\s*'views\.sql'/,
  'scripts/apply_v_facturado_cobrado.py': /'bigquery'\s*\/\s*'views\.sql'/,
  'scripts/apply_v_deuda.py': /'bigquery'\s*\/\s*'views\.sql'/,
  'scripts/deploy_v_cartera_vendor.py': /"bigquery\/views\.sql"/,
  'bigquery/deploy_cobranzas.py': /'cobranzas_bike\.sql'/,
};

describe('etapa 0: copias del repo alineadas con bigquery/etapa0/nueva', () => {
  for (const [archivo, vistas] of Object.entries(SENTENCIAS)) {
    for (const vista of vistas) {
      it(`${archivo} crea ${vista} igual que etapa0/nueva`, () => {
        const marca = `CREATE OR REPLACE VIEW \`app-vendedores-shimano.shimano_app.${vista}\``;
        expect(leer(archivo).split(marca)).toHaveLength(2);
        expect(cuerpo(sentencia(leer(archivo), vista))).toEqual(canonico(vista));
      });
    }
  }

  for (const [archivo, vista] of Object.entries(CUERPOS)) {
    it(`${archivo} tiene el cuerpo de ${vista} igual que etapa0/nueva`, () => {
      expect(cuerpo(leer(archivo))).toEqual(canonico(vista));
    });
  }

  for (const [script, fuente] of Object.entries(SCRIPTS)) {
    it(`${script} toma la definición de un archivo vigilado`, () => {
      expect(leer(script)).toMatch(fuente);
    });
  }

  it('el extractor no se cuelga con un comentario /* sin cerrar', () => {
    const sql =
      'CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.x` AS\nSELECT 1 /* sin cerrar';
    expect(sentencia(sql, 'x')).toBe(sql);
  });

  it('el extractor se detiene en el ; final y no en uno de un comentario', () => {
    const sql =
      "-- a;\nCREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.x` AS\nSELECT ';' AS c -- ;\nFROM (SELECT 1);\n-- otra;";
    expect(sentencia(sql, 'x')).toBe(
      "CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.x` AS\nSELECT ';' AS c -- ;\nFROM (SELECT 1);"
    );
  });
});
