// @ts-check
/**
 * Etapa 3 de la normalización de BigQuery: dimensiones y tablas de asignación
 * (dataset shimano_model).
 *
 * El SQL de cada tabla vive en functions/modelo/<tabla>.sql: una cabecera de
 * comentarios y un SELECT. De ahí sale también la creación a mano
 * (bigquery/etapa3/sql.mjs), para que haya una sola copia.
 *
 * Son catálogos chicos cuya fuente se recarga entera, así que comparar fila por
 * fila leería lo mismo que rearmar. En cada corrida:
 *   1. mira la fecha de modificación de las fuentes (no lee datos);
 *   2. rearma solo las tablas con alguna fuente nueva o con el SQL cambiado, y
 *      todas cuando cambia el día: el calendario y la cotización dependen de la fecha;
 *   3. antes de reemplazar una tabla controla la nueva en una copia: clave
 *      única, sin claves vacías y sin una caída de filas. Si falla, queda la anterior.
 *
 * Las tablas map_ que se editan a mano NO están acá: se siembran una sola vez
 * con bigquery/etapa3/sembrar_*.sql y la función solo las lee.
 *
 * Interruptor: app_config/feature_flags.modelo_bq_disabled = true.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const PROYECTO = 'app-vendedores-shimano';
export const DATASET = 'shimano_model';
/** Si la tabla nueva pierde más que esta parte de las filas, no se reemplaza. */
export const CAIDA_MAXIMA = 0.05;

/**
 * `fuentes`: tablas (no vistas) que, al cambiar, obligan a rearmar.
 * El orden importa: una tabla del modelo va después de las que lee.
 * `puedeAchicarse`: la gente borra filas en la app, así que no lleva freno de filas.
 * @typedef {{tabla: string, clave: string[], descripcion: string, fuentes: string[], puedeAchicarse?: boolean}} Modelo
 * @type {Modelo[]}
 */
export const MODELOS = [
  {
    tabla: 'dim_fecha',
    clave: ['fecha'],
    descripcion:
      'Calendario: una fila por día desde 2020 hasta un año después de hoy. es_habil es lunes a viernes: no descuenta feriados.',
    fuentes: [],
  },
  {
    tabla: 'dim_tipo_cambio',
    clave: ['fecha', 'moneda'],
    descripcion:
      'Cotización de SAP en pesos por día y moneda. Los días sin cotización llevan la última anterior (es_arrastrada = TRUE). La fecha que corresponde usar en cada caso es la regla 3 de REGLAS.md (22/12/2026).',
    fuentes: ['shimano_app.sap_tipo_cambio_raw'],
  },
  {
    tabla: 'dim_banco',
    clave: ['bank_code'],
    descripcion: 'Bancos de SAP: una fila por código.',
    fuentes: ['shimano_app.sap_banks_raw'],
  },
  {
    tabla: 'dim_deposito',
    clave: ['deposito'],
    descripcion:
      'Depósitos de SAP: una fila por código. vendible = TRUE solo en el 11 (Pesca) y el 10 (Bike), regla 8 de REGLAS.md (22/12/2026).',
    fuentes: ['shimano_app.sap_items_raw'],
  },
  {
    tabla: 'dim_geografia',
    clave: ['provincia_codigo'],
    descripcion: 'Provincias: código INDEC, nombre único sin acentos y región.',
    fuentes: [],
  },
  {
    tabla: 'map_cliente_vendedor',
    clave: ['card_code', 'division'],
    descripcion:
      'Vendedor actual de cada cliente por división (PESCA o BIKE) y de dónde sale: la app en Pesca, SAP en Bike. Los clientes de división 3 tienen dos filas. Es la única respuesta a quién es el vendedor de un cliente. A_DEFINIR = lo tiene que decidir una persona. Reglas 4, 6, 10 y 11 de REGLAS.md (22/12/2026).',
    fuentes: [
      'shimano_app.client_applications_vigente',
      'shimano_app.sap_bp_raw',
      'shimano_model.map_cliente_vendedor_decision',
      'shimano_model.map_vendedor_alias',
      'shimano_stg.app_clientes',
    ],
  },
  {
    tabla: 'dim_vendedor',
    clave: ['vendedor_key'],
    descripcion:
      'Vendedores: una fila por persona (de la app o solo de SAP) y los grupos Sin asignar, A definir, Empleado y Empresa del grupo. Reglas 10 y 11 de REGLAS.md (22/12/2026).',
    fuentes: [
      'shimano_app.sap_sales_persons_raw',
      'shimano_app.vendedores_dim',
      'shimano_model.map_vendedor_alias',
    ],
  },
  {
    tabla: 'dim_cliente',
    clave: ['card_code'],
    descripcion:
      'Clientes: una fila por código de SAP, con vendedor actual, provincia, zona y división. Los hechos toman de acá vendedor, provincia y zona. Reglas 4, 5, 6, 10 y 11 de REGLAS.md (22/12/2026).',
    fuentes: [
      'shimano_app.client_applications_vigente',
      'shimano_app.sap_bp_raw',
      'shimano_model.dim_geografia',
      'shimano_model.map_cliente_vendedor',
      'shimano_model.map_provincia_alias',
      'shimano_model.map_zona_regla',
      'shimano_stg.app_clientes',
    ],
  },
  {
    tabla: 'dim_producto',
    clave: ['item_code'],
    descripcion:
      'Artículos de SAP, Pesca y Bike: familia, subfamilia, modalidad, precio de lista (en su moneda) y costo vigente. En Pesca, familia y subfamilia salen de SAP o, si faltan, de map_producto_regla. Regla 5 de REGLAS.md (22/12/2026).',
    fuentes: [
      'shimano_app.sap_items_bike_raw',
      'shimano_app.sap_items_raw',
      'shimano_model.map_producto_regla',
    ],
  },
  {
    tabla: 'dim_lead',
    clave: ['application_id'],
    descripcion:
      'Solicitudes de alta vigentes: estado, código de SAP si ya es cliente, vendedor y provincia.',
    fuentes: [
      'shimano_app.client_applications_vigente',
      'shimano_model.map_provincia_alias',
      'shimano_model.map_vendedor_alias',
    ],
  },
  {
    tabla: 'dim_campania',
    clave: ['campaign_id'],
    descripcion: 'Campañas comerciales vigentes en la app: fechas, alcance y objetivo.',
    fuentes: ['shimano_stg.app_campanias'],
    puedeAchicarse: true,
  },
  {
    tabla: 'puente_campania_articulo',
    clave: ['campaign_id', 'item_code'],
    descripcion: 'Artículos de cada campaña de dim_campania.',
    fuentes: ['shimano_stg.app_campanias'],
    puedeAchicarse: true,
  },
];

/** @param {string} tabla */
export function leerSelect(tabla) {
  const sql = readFileSync(new URL(`../modelo/${tabla}.sql`, import.meta.url), 'utf8');
  return sql.replace(/\r\n/g, '\n').trim().replace(/;$/, '');
}

const nombre = (/** @type {string} */ t) => `\`${PROYECTO}.${DATASET}.${t}\``;
const enPrueba = (/** @type {Modelo} */ m) => nombre(`_nueva_${m.tabla}`);

/** @param {Modelo} m @param {string} destino */
function sqlTabla(m, destino) {
  return `CREATE OR REPLACE TABLE ${destino}
CLUSTER BY ${m.clave.join(', ')}
OPTIONS (description = '${m.descripcion} Clave: ${m.clave.join(', ')}. La escribe modeloBqCF.')
AS SELECT *, CURRENT_TIMESTAMP() AS _loaded_at FROM (
${leerSelect(m.tabla)}
)`;
}

/** Creación directa, para el script a mano. @param {Modelo} m */
export const sqlCrear = (m) => sqlTabla(m, nombre(m.tabla));
/** @param {Modelo} m */
export const sqlPreparar = (m) => sqlTabla(m, enPrueba(m));

/** Filas, claves repetidas y claves vacías de la copia. @param {Modelo} m */
export function sqlRevisar(m) {
  const vacia = m.clave.map((c) => `${c} IS NULL`).join(' OR ');
  return `SELECT COUNT(*) AS filas,
  COUNT(*) - COUNT(DISTINCT TO_JSON_STRING(STRUCT(${m.clave.join(', ')}))) AS repetidas,
  COUNTIF(${vacia}) AS vacias
FROM ${enPrueba(m)}`;
}

/** Pasa la copia controlada a la tabla y borra la copia. @param {Modelo} m */
export function sqlPublicar(m) {
  return `CREATE OR REPLACE TABLE ${nombre(m.tabla)} COPY ${enPrueba(m)};
DROP TABLE ${enPrueba(m)};`;
}

/** Fecha de modificación y filas de las tablas de un dataset. No lee datos. @param {string} dataset */
export function sqlTablas(dataset) {
  return `SELECT table_id, last_modified_time AS ms, row_count AS filas FROM \`${PROYECTO}.${dataset}.__TABLES__\``;
}

/** @param {number} nowMs */
export const diaArgentina = (nowMs) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(nowMs);

/**
 * @typedef {Record<string, {version?: string}>} Estado
 * @param {{
 *   consultar: (sql: string) => Promise<any[]>,
 *   leerEstado: () => Promise<Estado | undefined>,
 *   guardarEstado: (e: Estado) => Promise<void>,
 *   flags: Record<string, unknown>,
 *   nowMs: number,
 *   modelos?: Modelo[],
 * }} deps
 * @returns {Promise<import('./sync-status-core.js').ResultadoSync>}
 */
export async function refrescarModelo(deps) {
  if (deps.flags.modelo_bq_disabled === true) return { ok: false, error: 'apagada a mano' };
  const modelos = deps.modelos || MODELOS;
  const estado = (await deps.leerEstado()) || {};
  const datasets = [
    ...new Set([DATASET, ...modelos.flatMap((m) => m.fuentes.map((f) => f.split('.')[0]))]),
  ];
  /** @type {Map<string, {ms: string, filas: number}>} */
  const tablas = new Map();
  await Promise.all(
    datasets.map(async (ds) => {
      for (const t of await deps.consultar(sqlTablas(ds))) {
        tablas.set(`${ds}.${t.table_id}`, { ms: String(t.ms), filas: Number(t.filas) });
      }
    })
  );
  const dia = diaArgentina(deps.nowMs);
  /** @type {Map<string, string>} */
  const versiones = new Map();
  /** @type {string[]} */
  const hechas = [];
  /** @type {string[]} */
  const fallas = [];
  for (const m of modelos) {
    try {
      const faltan = m.fuentes.filter((f) => !tablas.has(f));
      if (faltan.length) throw new Error(`falta la fuente ${faltan.join(', ')}`);
      // De una tabla del propio modelo vale su versión: su fecha cambia al publicarla.
      const partes = m.fuentes.map((f) => versiones.get(f) || tablas.get(f)?.ms);
      const version = createHash('sha256')
        .update([dia, leerSelect(m.tabla), ...partes].join('|'))
        .digest('hex')
        .slice(0, 16);
      const actual = tablas.get(`${DATASET}.${m.tabla}`);
      if (!actual || estado[m.tabla]?.version !== version) {
        await rearmar(deps, m, actual?.filas || 0);
        tablas.set(`${DATASET}.${m.tabla}`, { ms: '', filas: 0 });
        await deps.guardarEstado({ [m.tabla]: { version } });
        hechas.push(m.tabla);
      }
      versiones.set(`${DATASET}.${m.tabla}`, version);
    } catch (e) {
      fallas.push(`${m.tabla}: ${/** @type {any} */ (e)?.message || e}`);
    }
  }
  if (fallas.length) return { ok: false, errores: fallas.length, error: fallas.join('; ') };
  return { ok: true, detalle: hechas.length ? `rearmadas: ${hechas.join(', ')}` : 'sin cambios' };
}

/** @param {Parameters<typeof refrescarModelo>[0]} deps @param {Modelo} m @param {number} antes */
async function rearmar(deps, m, antes) {
  await deps.consultar(sqlPreparar(m));
  const [r] = await deps.consultar(sqlRevisar(m));
  const filas = Number(r?.filas) || 0;
  if (Number(r?.repetidas) > 0) throw new Error(`${r.repetidas} claves repetidas`);
  if (Number(r?.vacias) > 0) throw new Error(`${r.vacias} claves vacías`);
  if (!m.puedeAchicarse) frenarSiBajo(filas, antes);
  await deps.consultar(sqlPublicar(m));
}

/** Una carga cortada en SAP deja pocas filas. @param {number} filas @param {number} antes */
function frenarSiBajo(filas, antes) {
  if (filas === 0) throw new Error('quedó vacía');
  if (filas < antes * (1 - CAIDA_MAXIMA)) throw new Error(`bajó de ${antes} a ${filas} filas`);
}
